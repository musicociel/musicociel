import type { IncomingMessage, ServerResponse } from "node:http";
import { userSubject, type PatScope, type Principal } from "@musicociel/auth";
import {
  clearSessionCookieHeader,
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
  auth: DeviceAuth;
  accounts: AccountStore;
  oidc: OidcManager;
  allowLocalSignup: boolean;
  publicUrl?: string;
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
    principal: Principal,
  ): Promise<boolean> {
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
      const user = await ctx.accounts.verifyLocalCredentials(
        body.username,
        body.password,
      );
      if (!user) {
        ctx.writeJson(res, 401, { error: "invalid_credentials" });
        return true;
      }
      const session = await ctx.accounts.createSession(user, "local");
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
      const inviteAllowed =
        typeof body.inviteSecret === "string" &&
        ctx.auth.allowsLocalSignupForSecret(body.inviteSecret);
      if (!ctx.allowLocalSignup && !inviteAllowed) {
        ctx.writeJson(res, 403, { error: "signup_disabled" });
        return true;
      }
      try {
        const created = await ctx.accounts.createUser({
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
        const session = await ctx.accounts.createSession(user, "local");
        ctx.writeJson(
          res,
          201,
          { user },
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
      if (token) await ctx.accounts.revokeSession(token);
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
        url.searchParams.get("provider") ??
        ctx.oidc.listProviders()[0]?.id ??
        "";
      if (!providerId || !ctx.oidc.hasProvider(providerId)) {
        ctx.writeJson(res, 404, { error: "unknown_provider" });
        return true;
      }
      const returnTo = url.searchParams.get("returnTo") ?? "/";
      const redirectUri = `${ctx.baseUrlOf(req)}/auth/callback`;
      try {
        const { authorizationUrl, stateCookie } = await ctx.oidc.startLogin({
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
        const result = await ctx.oidc.handleCallback({
          code,
          state,
          cookieHeader: req.headers.cookie,
          secureCookie: secure,
        });
        const session = await ctx.accounts.createSession(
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
        ctx.auth.has(principal, "server", "admin");
      const list = ctx.accounts.listPats(all ? undefined : principal.user.id);
      ctx.writeJson(res, 200, list, { "Cache-Control": "no-store" });
      return true;
    }

    if (pathname === "/api/auth/tokens" && method === "POST") {
      if (!principal.user) {
        ctx.writeJson(res, 401, { error: "sign_in_required" });
        return true;
      }
      if (principal.patScopes !== undefined) {
        // Prevent a PAT from minting another PAT.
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
      const created = await ctx.accounts.createPat({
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
      const isAdmin = ctx.auth.has(principal, "server", "admin");
      const revoked = await ctx.accounts.revokePat(
        id,
        isAdmin ? undefined : principal.user.id,
      );
      if (!revoked) {
        ctx.writeJson(res, 404, { error: "not_found" });
        return true;
      }
      ctx.writeJson(res, 200, { ok: true }, { "Cache-Control": "no-store" });
      return true;
    }

    // Admin local user & user-grant management (server:admin only)
    if (pathname === "/api/auth/users" && method === "GET") {
      if (!ctx.auth.has(principal, "server", "admin")) {
        ctx.writeJson(res, 403, { error: "forbidden" });
        return true;
      }
      const localUsers = ctx.accounts.listUsers();
      const seen = new Set(localUsers.map((u) => u.id));
      const result = localUsers.map((u) => ({
        ...u,
        local: true,
        grants: ctx.auth.listSubjectGrants(userSubject(u.id)),
      }));
      for (const subject of ctx.auth.listSubjectsWithGrants("user:")) {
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
          grants: ctx.auth.listSubjectGrants(subject),
        });
      }
      ctx.writeJson(res, 200, result, { "Cache-Control": "no-store" });
      return true;
    }

    if (pathname === "/api/auth/users" && method === "POST") {
      if (!ctx.auth.has(principal, "server", "admin")) {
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
        const created = await ctx.accounts.createUser({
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
            grants: ctx.auth.listSubjectGrants(userSubject(created.id)),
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
      if (!ctx.auth.has(principal, "server", "admin")) {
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
          await ctx.auth.editSubjectGrant(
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
          ctx.writeJson(
            res,
            200,
            { grants: ctx.auth.listSubjectGrants(userSubject(userId)) },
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
            const ok = await ctx.accounts.setPassword(userId, body.password);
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
        const updated = await ctx.accounts.updateUser(userId, {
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
        ctx.writeJson(
          res,
          200,
          {
            ...updated,
            local: true,
            grants: ctx.auth.listSubjectGrants(userSubject(updated.id)),
          },
          { "Cache-Control": "no-store" },
        );
        return true;
      }

      if (!isGrants && method === "DELETE") {
        try {
          await ctx.auth.removeSubject(principal, userSubject(userId));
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
        await ctx.accounts.deleteUser(userId);
        await ctx.accounts.revokeUserSessions(userId);
        ctx.writeJson(res, 200, { ok: true }, { "Cache-Control": "no-store" });
        return true;
      }
    }

    return false;
  };
}
