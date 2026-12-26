import type { IncomingMessage, ServerResponse } from "node:http";
import { userSubject, type PatScope, type Principal } from "@musicociel/auth";
import {
  clearSessionCookieHeader,
  normalizeUsername,
  sessionCookieHeader,
  sessionTokenFromCookie,
  type AccountStore,
  type DeviceAuth,
  type OidcManager,
} from "@musicociel/auth/server";
import { rightsForScope } from "../protocol/rights.js";

function isValidScope(scope: string): boolean {
  return rightsForScope(scope).length > 0;
}

function isValidRight(scope: string, right: string): boolean {
  return rightsForScope(scope).includes(right);
}

const BODY_LIMIT = 32 * 1024;
const RATE_WINDOW_MS = 60_000;
const MAX_AUTH_ATTEMPTS = 15;

export interface AccountRoutesContext {
  auth: unknown;
  accounts: unknown;
  oidc: unknown;
  allowLocalSignup: boolean;
  publicUrl?: string;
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
  const auth = ctx.auth as DeviceAuth;
  const accounts = ctx.accounts as AccountStore;
  const oidc = ctx.oidc as OidcManager;
  const attempts = new Map<string, number[]>();

  function allowAttempt(key: string): boolean {
    const now = Date.now();
    const recent = (attempts.get(key) ?? []).filter(
      (ts) => now - ts < RATE_WINDOW_MS,
    );
    if (recent.length >= MAX_AUTH_ATTEMPTS) {
      attempts.set(key, recent);
      return false;
    }
    recent.push(now);
    attempts.set(key, recent);
    return true;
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
    const remote = req.socket.remoteAddress ?? "unknown";
    const secure = ctx.isSecureRequest(req);

    if (pathname === "/api/auth/login" && method === "POST") {
      if (!allowAttempt(`login:${remote}`)) {
        ctx.writeJson(res, 429, { error: "rate_limited" });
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
        typeof body.username !== "string" ||
        typeof body.password !== "string"
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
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
      const session = await accounts.createSession(user, "local");
      ctx.writeJson(
        res,
        200,
        { user },
        {
          "Set-Cookie": sessionCookieHeader(session.token, { secure }),
          "Cache-Control": "no-store",
        },
      );
      return true;
    }

    if (pathname === "/api/auth/signup" && method === "POST") {
      if (!allowAttempt(`signup:${remote}`)) {
        ctx.writeJson(res, 429, { error: "rate_limited" });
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
      if (principal.patId !== undefined || principal.patScopes !== undefined) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const hasSignupRight =
        ctx.allowLocalSignup || auth.has(principal, "server", "localSignup");
      const inviteAllowed =
        typeof body.inviteSecret === "string" &&
        auth.allowsLocalSignupForSecret(body.inviteSecret);
      if (!hasSignupRight && !inviteAllowed) {
        ctx.writeJson(res, 403, { error: "signup_disabled" });
        return true;
      }
      const normalizedId = normalizeUsername(body.username);
      const subject = userSubject(normalizedId);
      if (
        auth.listSubjectGrants(subject).length > 0 ||
        auth.hasSubjectInAnyGroup(subject)
      ) {
        ctx.writeJson(res, 409, { error: "username_reserved" });
        return true;
      }
      try {
        const created = await accounts.createUser({
          id: body.username,
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(typeof body.email === "string" ? { email: body.email } : {}),
          password: body.password,
        });
        const user = {
          id: created.id,
          name: created.name,
          ...(created.email ? { email: created.email } : {}),
          groups: created.groups,
          provider: "local",
        };
        let redeemed = false;
        if (inviteAllowed && typeof body.inviteSecret === "string") {
          const outcome = await auth.redeemLink(
            body.inviteSecret,
            { user },
            "user",
          );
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
            "Set-Cookie": sessionCookieHeader(session.token, { secure }),
            "Cache-Control": "no-store",
          },
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "invalid_request";
        const status = message.includes("already exists") ? 409 : 400;
        ctx.writeJson(res, status, { error: message });
      }
      return true;
    }

    if (pathname === "/api/auth/logout" && method === "POST") {
      const token = sessionTokenFromCookie(req.headers.cookie);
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

    if (pathname === "/auth/login" && method === "GET") {
      const providerId =
        url.searchParams.get("provider") ?? oidc.listProviders()[0]?.id ?? "";
      if (!providerId || !oidc.hasProvider(providerId)) {
        ctx.writeJson(res, 404, { error: "unknown_provider" });
        return true;
      }
      const returnTo = url.searchParams.get("returnTo") ?? "/";
      const redirectUri = `${ctx.baseUrlOf(req)}/auth/callback`;
      try {
        const { authorizationUrl, stateCookie } = await oidc.startLogin({
          providerId,
          redirectUri,
          returnTo,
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
        res.writeHead(302, { Location: "/login?error=oidc_failed" });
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
        const session = await accounts.createSession(
          result.user,
          result.providerId,
        );
        res.writeHead(302, {
          Location: result.returnTo,
          "Set-Cookie": [
            sessionCookieHeader(session.token, { secure }),
            result.clearStateCookie,
          ],
          "Cache-Control": "no-store",
        });
        res.end();
      } catch {
        res.writeHead(302, {
          Location: "/login?error=oidc_failed",
          "Cache-Control": "no-store",
        });
        res.end();
      }
      return true;
    }

    // Personal Access Tokens (signed-in users)
    if (pathname === "/api/auth/tokens" && method === "GET") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      const all =
        url.searchParams.get("all") === "1" &&
        auth.has(principal, "server", "admin");
      const list = accounts.listPats(all ? undefined : principal.user.id);
      ctx.writeJson(res, 200, list, { "Cache-Control": "no-store" });
      return true;
    }

    if (pathname === "/api/auth/tokens" && method === "POST") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      if (principal.patId !== undefined || principal.patScopes !== undefined) {
        // Prevent any PAT (scoped or unscoped) from minting another PAT.
        ctx.writeJson(res, 403, { error: "forbidden" });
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
      if (principal.patId !== undefined && principal.patId !== id) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const isAdmin = auth.has(principal, "server", "admin");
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

    // Admin local user & user-grant management (server:admin only)
    if (pathname === "/api/auth/users" && method === "GET") {
      if (!auth.has(principal, "server", "admin")) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const localUsers = accounts.listUsers();
      const seen = new Set(localUsers.map((u) => u.id));
      const result = localUsers.map((u) => ({
        ...u,
        local: true,
        grants: auth.listSubjectGrants(userSubject(u.id)),
      }));
      for (const subject of auth.listSubjectsWithGrants("user:")) {
        const id = subject.slice("user:".length);
        if (seen.has(id)) continue;
        seen.add(id);
        result.push({
          id,
          name: id,
          groups: [],
          created: "",
          updated: "",
          local: false,
          grants: auth.listSubjectGrants(subject),
        });
      }
      ctx.writeJson(res, 200, result, { "Cache-Control": "no-store" });
      return true;
    }

    if (pathname === "/api/auth/users" && method === "POST") {
      if (!auth.has(principal, "server", "admin")) {
        ctx.writeJson(res, 403, { error: "forbidden" });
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
        typeof body.id !== "string" ||
        typeof body.password !== "string" ||
        (body.name !== undefined && typeof body.name !== "string") ||
        (body.email !== undefined && typeof body.email !== "string") ||
        (body.groups !== undefined &&
          (!Array.isArray(body.groups) ||
            body.groups.some((g) => typeof g !== "string")))
      ) {
        ctx.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      try {
        const created = await accounts.createUser({
          id: body.id,
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(typeof body.email === "string" ? { email: body.email } : {}),
          password: body.password,
          ...(Array.isArray(body.groups)
            ? { groups: body.groups as string[] }
            : {}),
        });
        ctx.writeJson(
          res,
          201,
          {
            ...created,
            local: true,
            grants: auth.listSubjectGrants(userSubject(created.id)),
          },
          { "Cache-Control": "no-store" },
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "invalid_request";
        const status = message.includes("already exists") ? 409 : 400;
        ctx.writeJson(res, status, { error: message });
      }
      return true;
    }

    if (pathname.startsWith("/api/auth/users/")) {
      if (!auth.has(principal, "server", "admin")) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const suffix = pathname.slice("/api/auth/users/".length);
      const isGrants = suffix.endsWith("/grants");
      const rawId = isGrants ? suffix.slice(0, -"/grants".length) : suffix;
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
          (body.add !== undefined && !Array.isArray(body.add)) ||
          (body.remove !== undefined && !Array.isArray(body.remove))
        ) {
          ctx.writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        try {
          await auth.editSubjectGrant(
            principal,
            userSubject(userId),
            body.scope,
            {
              ...(Array.isArray(body.add) ? { add: body.add as string[] } : {}),
              ...(Array.isArray(body.remove)
                ? { remove: body.remove as string[] }
                : {}),
            },
          );
          ctx.onSessionChange?.();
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
            error: error instanceof Error ? error.message : "error",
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
              error:
                error instanceof Error ? error.message : "invalid_password",
            });
            return true;
          }
        }
        const updated = await accounts.updateUser(userId, {
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(body.email === null || typeof body.email === "string"
            ? { email: body.email }
            : {}),
          ...(Array.isArray(body.groups)
            ? {
                groups: body.groups.filter(
                  (g): g is string => typeof g === "string",
                ),
              }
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
            local: true,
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
            error: error instanceof Error ? error.message : "error",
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
