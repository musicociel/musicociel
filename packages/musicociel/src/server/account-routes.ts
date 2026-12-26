import type { IncomingMessage, ServerResponse } from "node:http";
import {
  paginate,
  parsePageParams,
  safeSameOriginUrl,
  userSubject,
  type PatScope,
  type Principal,
} from "@musicociel/auth";
import {
  clearSessionCookieHeader,
  createDirectory,
  normalizeUsername,
  sessionCookieHeader,
  sessionRemainingTtlMs,
  sessionTokenFromCookie,
  type AccountStore,
  type AuthEngine,
  type DirectoryKind,
  type OidcManager,
} from "@musicociel/auth/server";
import { rolesForScope } from "../protocol/rights.js";
import { appLink } from "../core/app-link.js";
import type { Mailer } from "./mailer.js";

function isValidScope(scope: string): boolean {
  return rolesForScope(scope).length > 0;
}

function isValidRight(scope: string, right: string): boolean {
  return rolesForScope(scope).includes(right);
}

function accountErrorCode(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("Username must")) return "invalid_username";
  if (message.startsWith("Password must")) return "invalid_password";
  return /^[a-z_]+$/u.test(message) ? message : fallback;
}

function userCreationError(error: unknown): {
  status: number;
  code: "username_taken" | "invalid_request";
} {
  const message = error instanceof Error ? error.message : "";
  return message.includes("already exists")
    ? { status: 409, code: "username_taken" }
    : { status: 400, code: "invalid_request" };
}

const BODY_LIMIT = 32 * 1024;
const RATE_WINDOW_MS = 60_000;
const MAX_AUTH_ATTEMPTS = 15;
const MAX_AUTH_ATTEMPTS_PER_ADDRESS = 60;
const MAX_AUTH_ATTEMPT_KEYS = 10_000;
const MAX_FORGOT_ATTEMPTS_PER_IDENTIFIER = 5;
const FORGOT_WINDOW_MS = 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const SET_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;

function appRoute(
  baseUrl: string,
  route: string,
  params?: Record<string, string>,
): string {
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/u, "");
  return appLink(basePath, route, params);
}

export interface AccountRoutesContext {
  auth: unknown;
  accounts: unknown;
  oidc: unknown;
  publicUrl?: string;
  mailer?: Mailer;
  now?: () => number;
  clientAddress?: (req: IncomingMessage) => string;
  /** Declarative provider-scoped admin identities (`local:<username>` or `oidc:<provider>:<subOrUsername>`). */
  adminIdentities?: readonly string[];
  onSessionChange?: () => void;
  baseUrlOf(req: IncomingMessage): string;
  isSecureRequest(req: IncomingMessage): boolean;
  writeJson(
    res: ServerResponse,
    status: number,
    body: unknown,
    headers?: Record<string, string | string[]>,
  ): void;
}

function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown> | "too_large" | "invalid" | "aborted"> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (
      result: Record<string, unknown> | "too_large" | "invalid" | "aborted",
    ) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > BODY_LIMIT) {
        req.destroy();
        finish("too_large");
        return;
      }
      chunks.push(chunk);
    });
    req.on("aborted", () => finish("aborted"));
    req.on("error", () => finish("aborted"));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        finish({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          finish("invalid");
          return;
        }
        finish(parsed as Record<string, unknown>);
      } catch {
        finish("invalid");
      }
    });
  });
}

function parsePatScopes(raw: unknown): PatScope[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 32) return undefined;
  const result: PatScope[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return undefined;
    const obj = item as Record<string, unknown>;
    if (typeof obj.scope !== "string" || !isValidScope(obj.scope))
      return undefined;
    if (!Array.isArray(obj.rights) || obj.rights.length === 0) return undefined;
    const rights: string[] = [];
    for (const r of obj.rights) {
      if (typeof r !== "string" || !isValidRight(obj.scope, r))
        return undefined;
      rights.push(r);
    }
    result.push({ scope: obj.scope, rights: [...new Set(rights)] });
  }
  return result;
}

export function createAccountRouteHandler(ctx: AccountRoutesContext) {
  const auth = ctx.auth as AuthEngine;
  const accounts = ctx.accounts as AccountStore;
  const oidc = ctx.oidc as OidcManager;
  const directory = createDirectory({ auth, accounts });
  const adminIdentities = new Set(ctx.adminIdentities ?? []);
  const attempts = new Map<
    string,
    { timestamps: number[]; windowMs: number }
  >();
  let lastPrune = Number.NEGATIVE_INFINITY;

  function allowAttempt(
    key: string,
    maxAttempts = MAX_AUTH_ATTEMPTS,
    windowMs = RATE_WINDOW_MS,
  ): boolean {
    const now = ctx.now?.() ?? Date.now();
    if (now - lastPrune >= RATE_WINDOW_MS) {
      for (const [attemptKey, entry] of attempts) {
        if (entry.timestamps.every((ts) => now - ts >= entry.windowMs))
          attempts.delete(attemptKey);
      }
      lastPrune = now;
    }
    const previous = attempts.get(key);
    const recent = (previous?.timestamps ?? []).filter(
      (ts) => now - ts < windowMs,
    );
    if (recent.length >= maxAttempts) {
      attempts.set(key, { timestamps: recent, windowMs });
      return false;
    }
    if (!attempts.has(key)) {
      while (attempts.size >= MAX_AUTH_ATTEMPT_KEYS) {
        const oldestKey = attempts.keys().next().value;
        if (oldestKey === undefined) break;
        attempts.delete(oldestKey);
      }
    }
    recent.push(now);
    attempts.set(key, { timestamps: recent, windowMs });
    return true;
  }

  function loginUrl(purpose: "reset" | "verify", token: string): string {
    return appLink(ctx.publicUrl ?? "", "/login", { [purpose]: token });
  }

  function sendLater(message: {
    to: string;
    subject: string;
    text: string;
  }): void {
    const mailer = ctx.mailer;
    if (!mailer || !ctx.publicUrl) return;
    setImmediate(() => {
      void mailer.send(message).catch(() => undefined);
    });
  }

  function sendPasswordLink(
    email: string,
    name: string,
    token: string,
    expiresInMs: number,
    isSetup: boolean,
  ): void {
    const action = isSetup ? "set your password" : "reset your password";
    const hours = Math.max(1, Math.round(expiresInMs / (60 * 60 * 1000)));
    sendLater({
      to: email,
      subject: isSetup
        ? "Set your Musicociel password"
        : "Reset your Musicociel password",
      text: [
        `Hello ${name},`,
        "",
        `Use this one-time link to ${action}:`,
        loginUrl("reset", token),
        "",
        `The link expires in ${String(hours)} hour${hours === 1 ? "" : "s"}.`,
        "If you did not request this, you can ignore this message.",
      ].join("\n"),
    });
  }

  function sendVerificationLink(
    email: string,
    name: string,
    token: string,
  ): void {
    sendLater({
      to: email,
      subject: "Verify your Musicociel e-mail",
      text: [
        `Hello ${name},`,
        "",
        "Use this one-time link to verify your e-mail address:",
        loginUrl("verify", token),
        "",
        "The link expires in 24 hours.",
        "If you did not request this, you can ignore this message.",
      ].join("\n"),
    });
  }

  async function applyDeclarativeAdminSeed(
    userId: string,
    candidates: readonly string[],
  ): Promise<void> {
    if (candidates.some((c) => adminIdentities.has(c))) {
      await auth.seedAdmins([userSubject(userId)]);
    }
  }

  return async function handleAccountRoutes(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    rawPrincipal: unknown,
  ): Promise<boolean> {
    const principal = rawPrincipal as Principal;
    const method = req.method ?? "GET";
    const pathname = url.pathname;
    const remote =
      ctx.clientAddress?.(req) ?? req.socket.remoteAddress ?? "unknown";
    const secure = ctx.isSecureRequest(req);

    // PATs are restricted to data/git APIs and may never mutate auth, accounts, or tokens.
    if (
      pathname.startsWith("/api/auth/") &&
      method !== "GET" &&
      method !== "HEAD" &&
      principal.patId !== undefined
    ) {
      ctx.writeJson(res, 403, { error: "forbidden" });
      return true;
    }

    if (pathname === "/api/auth/password/forgot" && method === "POST") {
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      const rawIdentifier =
        body !== "invalid" && typeof body.username === "string"
          ? body.username
          : body !== "invalid" && typeof body.email === "string"
            ? body.email
            : undefined;
      if (
        body === "invalid" ||
        rawIdentifier === undefined ||
        !rawIdentifier.trim() ||
        rawIdentifier.trim().length > 320
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const isEmail = rawIdentifier.includes("@");
      const normalizedIdentifier = isEmail
        ? rawIdentifier.trim().toLowerCase()
        : normalizeUsername(rawIdentifier);
      if (
        !allowAttempt(`forgot-ip:${remote}`, MAX_AUTH_ATTEMPTS_PER_ADDRESS) ||
        !allowAttempt(
          `forgot:${normalizedIdentifier}`,
          MAX_FORGOT_ATTEMPTS_PER_IDENTIFIER,
          FORGOT_WINDOW_MS,
        )
      ) {
        ctx.writeJson(res, 429, { error: "rate_limited" });
        return true;
      }

      ctx.writeJson(res, 202, { ok: true }, { "Cache-Control": "no-store" });
      if (ctx.mailer && ctx.publicUrl) {
        setImmediate(() => {
          void (async () => {
            const user = isEmail
              ? accounts
                  .listUsers()
                  .find(
                    (candidate) =>
                      candidate.email?.trim().toLowerCase() ===
                      normalizedIdentifier,
                  )
              : accounts.findUserByLocalUsername(normalizedIdentifier);
            if (
              !user ||
              user.disabled ||
              !user.localUsername ||
              !user.email ||
              user.emailVerified !== true
            ) {
              return;
            }
            const created = await accounts.createUserToken({
              userId: user.id,
              purpose: "password-reset",
              expiresInMs: PASSWORD_RESET_TTL_MS,
              bindEmail: true,
              replaceExisting: false,
            });
            if (!created?.email) return;
            sendPasswordLink(
              created.email,
              user.name,
              created.token,
              PASSWORD_RESET_TTL_MS,
              false,
            );
          })().catch(() => undefined);
        });
      }
      return true;
    }

    if (pathname === "/api/auth/password/reset" && method === "POST") {
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      if (
        body === "invalid" ||
        typeof body.token !== "string" ||
        !body.token ||
        typeof body.password !== "string"
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      if (!allowAttempt(`reset-ip:${remote}`, MAX_AUTH_ATTEMPTS_PER_ADDRESS)) {
        ctx.writeJson(res, 429, { error: "rate_limited" });
        return true;
      }
      try {
        const user = await accounts.resetPassword(body.token, body.password);
        if (!user) {
          ctx.writeJson(res, 400, { error: "invalid_token" });
          return true;
        }
        ctx.onSessionChange?.();
        ctx.writeJson(res, 200, { ok: true }, { "Cache-Control": "no-store" });
      } catch (error) {
        ctx.writeJson(res, 400, {
          error: error instanceof Error ? error.message : "invalid_password",
        });
      }
      return true;
    }

    if (pathname === "/api/auth/email/verify" && method === "POST") {
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      if (body === "invalid" || typeof body.token !== "string" || !body.token) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const verified = await accounts.verifyUserEmail(body.token);
      if (!verified) {
        ctx.writeJson(res, 400, { error: "invalid_token" });
        return true;
      }
      ctx.writeJson(res, 200, { ok: true }, { "Cache-Control": "no-store" });
      return true;
    }

    if (pathname === "/api/auth/login" && method === "POST") {
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      if (
        body === "invalid" ||
        typeof body.username !== "string" ||
        typeof body.password !== "string"
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const normalizedUsername = normalizeUsername(body.username);
      if (
        !allowAttempt(`login-ip:${remote}`, MAX_AUTH_ATTEMPTS_PER_ADDRESS) ||
        !allowAttempt(`login:${remote}:${normalizedUsername}`)
      ) {
        ctx.writeJson(res, 429, { error: "rate_limited" });
        return true;
      }
      const user = await accounts.verifyLocalCredentials(
        body.username,
        body.password,
      );
      if (!user) {
        ctx.writeJson(res, 401, { error: "invalid_credentials" });
        return true;
      }
      if (user.localUsername) {
        await applyDeclarativeAdminSeed(user.id, [
          `local:${user.localUsername}`,
        ]);
      }
      const session = await accounts.createSession(user, "local");
      ctx.writeJson(
        res,
        200,
        { user },
        {
          "Set-Cookie": sessionCookieHeader(session.token, auth.cookieSigner, {
            secure,
          }),
          "Cache-Control": "no-store",
        },
      );
      return true;
    }

    if (pathname === "/api/auth/signup" && method === "POST") {
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      if (
        body === "invalid" ||
        typeof body.username !== "string" ||
        typeof body.password !== "string" ||
        (body.name !== undefined && typeof body.name !== "string") ||
        (body.email !== undefined && typeof body.email !== "string") ||
        (body.inviteSecret !== undefined &&
          typeof body.inviteSecret !== "string")
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const normalizedUsername = normalizeUsername(body.username);
      if (
        !allowAttempt(`signup-ip:${remote}`, MAX_AUTH_ATTEMPTS_PER_ADDRESS) ||
        !allowAttempt(`signup:${remote}:${normalizedUsername}`)
      ) {
        ctx.writeJson(res, 429, { error: "rate_limited" });
        return true;
      }
      const inviteAllowed =
        typeof body.inviteSecret === "string" &&
        auth.allowsLocalSignupForInvite(body.inviteSecret);
      if (!inviteAllowed) {
        ctx.writeJson(res, 403, { error: "signup_disabled" });
        return true;
      }
      if (adminIdentities.has(`local:${normalizedUsername}`)) {
        ctx.writeJson(res, 409, { error: "username_reserved" });
        return true;
      }
      try {
        const created = await accounts.createUser({
          username: body.username,
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(typeof body.email === "string" ? { email: body.email } : {}),
          password: body.password,
        });
        const user = {
          id: created.id,
          name: created.name,
          ...(created.email ? { email: created.email } : {}),
          ...(created.localUsername
            ? { localUsername: created.localUsername }
            : {}),
          identities: created.identities,
          groups: [],
          provider: "local",
        };
        let redeemed = false;
        if (inviteAllowed && typeof body.inviteSecret === "string") {
          const outcome = await auth.redeemInvite(body.inviteSecret, { user });
          if (!outcome.ok) {
            await accounts.deleteUser(created.id);
            ctx.writeJson(res, outcome.status, { error: outcome.error });
            return true;
          }
          redeemed = true;
        }
        const session = await accounts.createSession(user, "local");
        ctx.writeJson(
          res,
          201,
          { user, ...(redeemed ? { redeemed: true } : {}) },
          {
            "Set-Cookie": sessionCookieHeader(
              session.token,
              auth.cookieSigner,
              { secure },
            ),
            "Cache-Control": "no-store",
          },
        );
      } catch (error) {
        const result = userCreationError(error);
        ctx.writeJson(res, result.status, { error: result.code });
      }
      return true;
    }

    if (pathname === "/api/auth/logout" && method === "POST") {
      const token = sessionTokenFromCookie(
        req.headers.cookie,
        auth.cookieSigner,
      );
      if (token) {
        await accounts.revokeSession(token);
        ctx.onSessionChange?.();
      }
      ctx.writeJson(
        res,
        200,
        { ok: true },
        {
          "Set-Cookie": clearSessionCookieHeader({ secure }),
          "Cache-Control": "no-store",
        },
      );
      return true;
    }

    if (
      (pathname === "/auth/login" || pathname === "/auth/link") &&
      method === "GET"
    ) {
      const isLink = pathname === "/auth/link";
      if (isLink && (!principal.user || principal.patId !== undefined)) {
        res.writeHead(302, {
          Location: appRoute(ctx.baseUrlOf(req), "/login", {
            error: "sign_in_required",
          }),
          "Cache-Control": "no-store",
        });
        res.end();
        return true;
      }
      const providerId =
        url.searchParams.get("provider") ?? oidc.listProviders()[0]?.id ?? "";
      if (!providerId || !oidc.hasProvider(providerId)) {
        ctx.writeJson(res, 404, { error: "unknown_provider" });
        return true;
      }
      const returnTo =
        safeSameOriginUrl(url.searchParams.get("returnTo")) ??
        appRoute(ctx.baseUrlOf(req), isLink ? "/login" : "/");
      const redirectUri = `${ctx.baseUrlOf(req)}/auth/callback`;
      try {
        const { authorizationUrl, stateCookie } = await oidc.startLogin({
          providerId,
          redirectUri,
          returnTo,
          ...(isLink && principal.user
            ? { linkUserId: principal.user.id }
            : {}),
          secureCookie: secure,
        });
        res.writeHead(302, {
          Location: authorizationUrl,
          "Set-Cookie": stateCookie,
          "Cache-Control": "no-store",
        });
        res.end();
      } catch (error) {
        ctx.writeJson(res, 502, {
          error: error instanceof Error ? error.message : "oidc_error",
        });
      }
      return true;
    }

    if (pathname === "/auth/callback" && method === "GET") {
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      if (!code || !state) {
        res.writeHead(302, {
          Location: appRoute(ctx.baseUrlOf(req), "/login", {
            error: "oidc_failed",
          }),
        });
        res.end();
        return true;
      }
      try {
        const result = await oidc.handleCallback({
          code,
          state,
          cookieHeader: req.headers.cookie,
          secureCookie: secure,
        });
        const returnTo =
          safeSameOriginUrl(result.returnTo) ??
          appRoute(ctx.baseUrlOf(req), "/");
        if (result.linkUserId) {
          if (
            !principal.user ||
            principal.patId !== undefined ||
            principal.user.id !== result.linkUserId
          ) {
            res.writeHead(302, {
              Location: appRoute(ctx.baseUrlOf(req), "/login", {
                error: "link_session_mismatch",
              }),
              "Set-Cookie": result.clearStateCookie,
              "Cache-Control": "no-store",
            });
            res.end();
            return true;
          }
          try {
            await accounts.linkOidcIdentity(result.linkUserId, result.identity);
          } catch (error) {
            const errCode =
              error instanceof Error &&
              error.message === "identity_already_linked"
                ? "identity_already_linked"
                : "oidc_failed";
            res.writeHead(302, {
              Location: appRoute(ctx.baseUrlOf(req), "/login", {
                error: errCode,
              }),
              "Set-Cookie": result.clearStateCookie,
              "Cache-Control": "no-store",
            });
            res.end();
            return true;
          }
          res.writeHead(302, {
            Location: returnTo,
            "Set-Cookie": result.clearStateCookie,
            "Cache-Control": "no-store",
          });
          res.end();
          return true;
        }

        const account = await accounts.findOrProvisionOidcUser(result.identity);
        const seedCandidates = [
          `oidc:${result.identity.provider}:${result.identity.subject}`,
          ...(result.identity.username
            ? [`oidc:${result.identity.provider}:${result.identity.username}`]
            : []),
        ];
        await applyDeclarativeAdminSeed(account.id, seedCandidates);
        const user = {
          id: account.id,
          name: account.name,
          ...(account.email ? { email: account.email } : {}),
          ...(account.localUsername
            ? { localUsername: account.localUsername }
            : {}),
          identities: account.identities,
          groups: result.identity.groups,
          provider: result.providerId,
        };
        const session = await accounts.createSession(user, result.providerId);
        res.writeHead(302, {
          Location: returnTo,
          "Set-Cookie": [
            sessionCookieHeader(session.token, auth.cookieSigner, { secure }),
            result.clearStateCookie,
          ],
          "Cache-Control": "no-store",
        });
        res.end();
      } catch (error) {
        const errCode =
          error instanceof Error && error.message === "account_disabled"
            ? "account_disabled"
            : "oidc_failed";
        res.writeHead(302, {
          Location: appRoute(ctx.baseUrlOf(req), "/login", {
            error: errCode,
          }),
          "Cache-Control": "no-store",
        });
        res.end();
      }
      return true;
    }

    // Update current signed-in user's display name
    if (pathname === "/api/auth/me" && method === "PATCH") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      if (principal.patId !== undefined) {
        ctx.writeJson(res, 403, { error: "pat_forbidden" });
        return true;
      }
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      if (typeof body === "string" || typeof body.name !== "string") {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const trimmed = body.name.trim().slice(0, 64);
      if (!trimmed) {
        ctx.writeJson(res, 400, { error: "invalid_name" });
        return true;
      }
      const updated = await accounts.updateUser(principal.user.id, {
        name: trimmed,
      });
      if (!updated) {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }
      ctx.onSessionChange?.();
      ctx.writeJson(
        res,
        200,
        { user: updated },
        { "Cache-Control": "no-store" },
      );
      return true;
    }

    // Set or update local username/password on the signed-in user's account
    if (pathname === "/api/auth/me/local" && method === "POST") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      if (principal.patId !== undefined) {
        ctx.writeJson(res, 403, { error: "pat_forbidden" });
        return true;
      }
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      if (
        typeof body === "string" ||
        typeof body.username !== "string" ||
        typeof body.password !== "string"
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const normalizedUsername = normalizeUsername(body.username);
      const currentUsername = accounts.getUser(
        principal.user.id,
      )?.localUsername;
      if (
        adminIdentities.has(`local:${normalizedUsername}`) &&
        normalizeUsername(currentUsername ?? "") !== normalizedUsername
      ) {
        ctx.writeJson(res, 409, { error: "username_reserved" });
        return true;
      }
      try {
        const rotatingPassword = accounts.hasLocalPassword(principal.user.id);
        const updated = await accounts.setLocalCredential(
          principal.user.id,
          body.username,
          body.password,
        );
        const headers: Record<string, string> = { "Cache-Control": "no-store" };
        if (rotatingPassword && principal.user.sessionHash) {
          const isOidcSession =
            principal.user.provider !== undefined &&
            principal.user.provider !== "local";
          const oidcStillLinked =
            isOidcSession &&
            updated.identities.some(
              (i) => i.provider === principal.user!.provider,
            );
          const sessionProvider = oidcStillLinked
            ? principal.user.provider!
            : "local";
          const sessionUser = oidcStillLinked
            ? { ...principal.user, ...updated }
            : { ...updated, groups: [], provider: "local" };
          const remainingTtlMs = oidcStillLinked
            ? sessionRemainingTtlMs(
                principal.user.sessionHash,
                ctx.now?.() ?? Date.now(),
              )
            : undefined;
          if (remainingTtlMs === undefined || remainingTtlMs > 0) {
            const session = await accounts.createSession(
              sessionUser,
              sessionProvider,
              remainingTtlMs,
            );
            headers["Set-Cookie"] = sessionCookieHeader(
              session.token,
              auth.cookieSigner,
              {
                secure,
                ...(remainingTtlMs !== undefined
                  ? { maxAgeSeconds: Math.floor(remainingTtlMs / 1000) }
                  : {}),
              },
            );
          }
        }
        ctx.onSessionChange?.();
        ctx.writeJson(res, 200, { user: updated }, headers);
      } catch (error) {
        const status =
          typeof error === "object" && error && "status" in error
            ? Number((error as { status: unknown }).status)
            : 400;
        ctx.writeJson(res, status, {
          error: accountErrorCode(error, "invalid_request"),
        });
      }
      return true;
    }

    if (pathname === "/api/auth/me/email" && method === "POST") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      const email =
        body !== "invalid" && typeof body.email === "string"
          ? body.email.trim()
          : "";
      if (!email || email.length > 320 || !/^[^@\s]+@[^@\s]+$/u.test(email)) {
        ctx.writeJson(res, 400, { error: "invalid_email" });
        return true;
      }
      if (
        !allowAttempt(
          `verify-user:${principal.user.id}`,
          MAX_FORGOT_ATTEMPTS_PER_IDENTIFIER,
          FORGOT_WINDOW_MS,
        ) ||
        !allowAttempt(
          `verify-to:${email.toLowerCase()}`,
          MAX_FORGOT_ATTEMPTS_PER_IDENTIFIER,
          FORGOT_WINDOW_MS,
        )
      ) {
        ctx.writeJson(res, 429, { error: "rate_limited" });
        return true;
      }
      const updated = await accounts.updateUser(principal.user.id, { email });
      if (!updated) {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }
      ctx.writeJson(
        res,
        200,
        { user: updated },
        { "Cache-Control": "no-store" },
      );
      if (
        updated.email &&
        updated.emailVerified !== true &&
        ctx.mailer &&
        ctx.publicUrl
      ) {
        setImmediate(() => {
          void (async () => {
            const created = await accounts.createUserToken({
              userId: updated.id,
              purpose: "email-verify",
              expiresInMs: EMAIL_VERIFY_TTL_MS,
            });
            if (!created?.email) return;
            sendVerificationLink(created.email, updated.name, created.token);
          })().catch(() => undefined);
        });
      }
      return true;
    }

    // Unlink an OIDC identity from the signed-in user's account
    if (
      pathname.startsWith("/api/auth/me/identities/") &&
      method === "DELETE"
    ) {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      if (principal.patId !== undefined) {
        ctx.writeJson(res, 403, { error: "pat_forbidden" });
        return true;
      }
      const rest = pathname.slice("/api/auth/me/identities/".length);
      const slash = rest.indexOf("/");
      if (slash <= 0 || slash === rest.length - 1) {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }
      let provider = "";
      let subject = "";
      try {
        provider = decodeURIComponent(rest.slice(0, slash));
        subject = decodeURIComponent(rest.slice(slash + 1));
      } catch {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }
      try {
        const updated = await accounts.unlinkOidcIdentity(
          principal.user.id,
          provider,
          subject,
        );
        ctx.onSessionChange?.();
        ctx.writeJson(
          res,
          200,
          { user: updated },
          { "Cache-Control": "no-store" },
        );
      } catch (error) {
        const status =
          typeof error === "object" && error && "status" in error
            ? Number((error as { status: unknown }).status)
            : 400;
        ctx.writeJson(res, status, {
          error: accountErrorCode(error, "invalid_request"),
        });
      }
      return true;
    }

    // Personal Access Tokens (signed-in users)
    if (pathname === "/api/auth/tokens" && method === "GET") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      if (principal.patId !== undefined) {
        ctx.writeJson(res, 403, { error: "pat_forbidden" });
        return true;
      }
      const all =
        url.searchParams.get("all") === "1" && auth.isAdmin(principal);
      const list = accounts.listPats(all ? undefined : principal.user.id);
      ctx.writeJson(res, 200, list, { "Cache-Control": "no-store" });
      return true;
    }

    if (pathname === "/api/auth/tokens" && method === "POST") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      if (
        body === "invalid" ||
        typeof body.label !== "string" ||
        !body.label.trim()
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const scopes = parsePatScopes(body.scopes);
      if (scopes === undefined) {
        ctx.writeJson(res, 400, { error: "invalid_scopes" });
        return true;
      }
      let expiresAt: string | undefined;
      if (body.expiresInDays !== undefined) {
        if (
          typeof body.expiresInDays !== "number" ||
          !Number.isFinite(body.expiresInDays) ||
          body.expiresInDays <= 0 ||
          body.expiresInDays > 3650
        ) {
          ctx.writeJson(res, 400, { error: "invalid_expiry" });
          return true;
        }
        expiresAt = new Date(
          Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000,
        ).toISOString();
      }
      const created = await accounts.createPat({
        user: principal.user,
        label: body.label,
        ...(scopes.length > 0 ? { scopes } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      });
      ctx.writeJson(res, 201, created, { "Cache-Control": "no-store" });
      return true;
    }

    if (pathname.startsWith("/api/auth/tokens/") && method === "DELETE") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      const id = decodeURIComponent(pathname.slice("/api/auth/tokens/".length));
      const isAdmin = auth.isAdmin(principal);
      const revoked = await accounts.revokePat(
        id,
        isAdmin ? undefined : principal.user.id,
      );
      if (!revoked) {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }
      ctx.onSessionChange?.();
      ctx.writeJson(res, 200, { ok: true }, { "Cache-Control": "no-store" });
      return true;
    }

    // Admin user & user-grant management (server:admin only)
    if (pathname === "/api/auth/users" && method === "GET") {
      if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const result = accounts
        .listUsers()
        .map((u) => ({
          ...u,
          local: Boolean(u.localUsername),
          hasPassword: accounts.hasLocalPassword(u.id),
          grants: auth.listSubjectGrants(userSubject(u.id)),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      ctx.writeJson(
        res,
        200,
        paginate(
          result,
          parsePageParams(url.searchParams),
          (user) =>
            `${user.name} ${user.localUsername ?? ""} ${user.identities.map((identity) => `${identity.provider} ${identity.subject} ${identity.email ?? ""}`).join(" ")}`,
        ),
        { "Cache-Control": "no-store" },
      );
      return true;
    }

    if (pathname === "/api/auth/directory" && method === "GET") {
      if (!auth.isAuthActor(principal) || !auth.canManageAnyScope(principal)) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const subjectsParam = url.searchParams.get("subjects");
      if (subjectsParam !== null) {
        const subjects = subjectsParam.split(",").filter(Boolean);
        if (subjects.length > 200) {
          ctx.writeJson(res, 400, { error: "too_many_subjects" });
          return true;
        }
        ctx.writeJson(
          res,
          200,
          { items: directory.resolve(principal, subjects) },
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      const kinds = (url.searchParams.get("kind") ?? "user,group,client")
        .split(",")
        .filter(
          (kind): kind is DirectoryKind =>
            kind === "user" || kind === "group" || kind === "client",
        );
      ctx.writeJson(
        res,
        200,
        directory.list(principal, kinds, parsePageParams(url.searchParams)),
        { "Cache-Control": "no-store" },
      );
      return true;
    }

    if (pathname === "/api/auth/users" && method === "POST") {
      if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const body = await readJsonBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        ctx.writeJson(res, 413, { error: "body_too_large" });
        return true;
      }
      const rawUsername =
        typeof body !== "string" && typeof body.username === "string"
          ? body.username
          : typeof body !== "string" && typeof body.id === "string"
            ? body.id
            : undefined;
      if (
        body === "invalid" ||
        rawUsername === undefined ||
        (body.password !== undefined && typeof body.password !== "string") ||
        (body.name !== undefined && typeof body.name !== "string") ||
        (body.email !== undefined && typeof body.email !== "string")
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      try {
        const created = await accounts.createUser({
          username: rawUsername,
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(typeof body.email === "string" ? { email: body.email } : {}),
          ...(typeof body.password === "string"
            ? { password: body.password }
            : {}),
        });
        if (created.email && ctx.mailer && ctx.publicUrl) {
          const isSetup = !accounts.hasLocalPassword(created.id);
          setImmediate(() => {
            void (async () => {
              const createdToken = await accounts.createUserToken({
                userId: created.id,
                purpose: isSetup ? "password-reset" : "email-verify",
                expiresInMs: isSetup
                  ? SET_PASSWORD_TTL_MS
                  : EMAIL_VERIFY_TTL_MS,
                bindEmail: true,
              });
              if (!createdToken?.email) return;
              if (isSetup) {
                sendPasswordLink(
                  createdToken.email,
                  created.name,
                  createdToken.token,
                  SET_PASSWORD_TTL_MS,
                  true,
                );
              } else {
                sendVerificationLink(
                  createdToken.email,
                  created.name,
                  createdToken.token,
                );
              }
            })().catch(() => undefined);
          });
        }
        ctx.writeJson(
          res,
          201,
          {
            ...created,
            local: true,
            hasPassword: accounts.hasLocalPassword(created.id),
            grants: auth.listSubjectGrants(userSubject(created.id)),
          },
          { "Cache-Control": "no-store" },
        );
      } catch (error) {
        const result = userCreationError(error);
        ctx.writeJson(res, result.status, { error: result.code });
      }
      return true;
    }

    if (pathname.startsWith("/api/auth/users/")) {
      if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const suffix = pathname.slice("/api/auth/users/".length);
      const isGrants = suffix.endsWith("/grants");
      const isResetLink = suffix.endsWith("/reset-link");
      const isResetEmail = suffix.endsWith("/reset-email");
      const actionSuffix = isResetLink
        ? "/reset-link"
        : isResetEmail
          ? "/reset-email"
          : isGrants
            ? "/grants"
            : "";
      const rawId = actionSuffix
        ? suffix.slice(0, -actionSuffix.length)
        : suffix;
      let userId = "";
      try {
        userId = decodeURIComponent(rawId);
      } catch {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }
      if (!userId || userId.includes("/")) {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }

      if (isResetLink && method === "POST") {
        const user = accounts.getUser(userId);
        if (!user) {
          ctx.writeJson(res, 404, { error: "not_found" });
          return true;
        }
        if (!user.localUsername) {
          ctx.writeJson(res, 409, { error: "local_account_required" });
          return true;
        }
        if (user.disabled) {
          ctx.writeJson(res, 409, { error: "account_disabled" });
          return true;
        }
        const expiresInMs = accounts.hasLocalPassword(userId)
          ? PASSWORD_RESET_TTL_MS
          : SET_PASSWORD_TTL_MS;
        const created = await accounts.createUserToken({
          userId,
          purpose: "password-reset",
          expiresInMs,
        });
        if (!created) {
          ctx.writeJson(res, 409, { error: "account_unavailable" });
          return true;
        }
        ctx.writeJson(
          res,
          200,
          {
            url: loginUrl("reset", created.token),
            expiresAt: created.expiresAt,
          },
          { "Cache-Control": "no-store" },
        );
        return true;
      }

      if (isResetEmail && method === "POST") {
        const user = accounts.getUser(userId);
        if (!user) {
          ctx.writeJson(res, 404, { error: "not_found" });
          return true;
        }
        if (!ctx.mailer || !ctx.publicUrl) {
          ctx.writeJson(res, 409, { error: "mail_not_configured" });
          return true;
        }
        if (!user.email || user.emailVerified !== true) {
          ctx.writeJson(res, 409, { error: "email_not_verified" });
          return true;
        }
        const expiresInMs = accounts.hasLocalPassword(userId)
          ? PASSWORD_RESET_TTL_MS
          : SET_PASSWORD_TTL_MS;
        const created = await accounts.createUserToken({
          userId,
          purpose: "password-reset",
          expiresInMs,
          bindEmail: true,
        });
        if (!created) {
          ctx.writeJson(res, 409, { error: "account_unavailable" });
          return true;
        }
        ctx.writeJson(res, 202, { ok: true }, { "Cache-Control": "no-store" });
        if (created.email)
          sendPasswordLink(
            created.email,
            user.name,
            created.token,
            expiresInMs,
            !accounts.hasLocalPassword(userId),
          );
        return true;
      }

      if (isGrants && method === "PATCH") {
        const body = await readJsonBody(req);
        if (body === "aborted") return true;
        if (body === "too_large") {
          ctx.writeJson(res, 413, { error: "body_too_large" });
          return true;
        }
        if (
          body === "invalid" ||
          typeof body.scope !== "string" ||
          !isValidScope(body.scope) ||
          !Array.isArray(body.roles)
        ) {
          ctx.writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        try {
          await auth.setSubjectGrant(
            principal,
            userSubject(userId),
            body.scope,
            body.roles as string[],
          );
          ctx.writeJson(
            res,
            200,
            { grants: auth.listSubjectGrants(userSubject(userId)) },
            { "Cache-Control": "no-store" },
          );
        } catch (error) {
          const status =
            typeof error === "object" && error && "status" in error
              ? Number((error as { status: unknown }).status)
              : 400;
          ctx.writeJson(res, status, {
            error: accountErrorCode(error, "invalid_request"),
          });
        }
        return true;
      }

      if (!isGrants && method === "PATCH") {
        const body = await readJsonBody(req);
        if (body === "aborted") return true;
        if (body === "too_large") {
          ctx.writeJson(res, 413, { error: "body_too_large" });
          return true;
        }
        if (body === "invalid") {
          ctx.writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        if (typeof body.password === "string" && body.password.length > 0) {
          try {
            const ok = await accounts.setPassword(userId, body.password);
            if (!ok) {
              ctx.writeJson(res, 404, { error: "not_found" });
              return true;
            }
          } catch (error) {
            ctx.writeJson(res, 400, {
              error: accountErrorCode(error, "invalid_password"),
            });
            return true;
          }
        }
        if (body.disabled === true) {
          const target = accounts.getUser(userId);
          if (target && !target.disabled) {
            const wasAdmin = auth.hasAnyAdminUser();
            await accounts.updateUser(userId, { disabled: true });
            if (wasAdmin && !auth.hasAnyAdminUser()) {
              await accounts.updateUser(userId, { disabled: false });
              ctx.writeJson(res, 409, { error: "last_admin" });
              return true;
            }
          }
        }
        const updated = await accounts.updateUser(userId, {
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(body.email === null || typeof body.email === "string"
            ? { email: body.email }
            : {}),
          ...(typeof body.disabled === "boolean"
            ? { disabled: body.disabled }
            : {}),
        });
        if (!updated) {
          ctx.writeJson(res, 404, { error: "not_found" });
          return true;
        }
        ctx.onSessionChange?.();
        ctx.writeJson(
          res,
          200,
          {
            ...updated,
            local: Boolean(updated.localUsername),
            grants: auth.listSubjectGrants(userSubject(updated.id)),
          },
          { "Cache-Control": "no-store" },
        );
        return true;
      }

      if (!isGrants && method === "DELETE") {
        try {
          await auth.removeSubject(principal, userSubject(userId));
        } catch (error) {
          const status =
            typeof error === "object" && error && "status" in error
              ? Number((error as { status: unknown }).status)
              : 400;
          ctx.writeJson(res, status, {
            error: accountErrorCode(error, "invalid_request"),
          });
          return true;
        }
        await accounts.deleteUser(userId);
        await accounts.revokeUserSessions(userId);
        await accounts.revokeUserPats(userId);
        ctx.onSessionChange?.();
        ctx.writeJson(res, 200, { ok: true }, { "Cache-Control": "no-store" });
        return true;
      }
    }

    return false;
  };
}
