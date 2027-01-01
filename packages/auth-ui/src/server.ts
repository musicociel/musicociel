import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AUTH_LOCAL_PASSWORD_ROLE,
  AUTH_METHOD_SCOPE,
  AUTH_OIDC_SCOPE_PREFIX,
  AUTH_OIDC_SIGN_IN_ROLE,
  manageRoleForScope,
  specForScope,
  oidcSignInScope,
  validRolesForScope,
  expandScopeRoles,
  isAdminGrant,
  isAuthMethodScope,
  isElevatedUser,
  normalizePasswordPolicy,
  type AuthPolicy,
  type PasswordPolicy,
  type Principal,
} from "@musicociel/auth";
import {
  BODY_TOO_LARGE_HEADERS,
  readJsonBody,
  type AuthEngine,
  type OidcManager,
} from "@musicociel/auth/server";
import { authMutationRequiresElevation } from "@musicociel/auth/server";
import type {
  AuthUiLocalizedMessageOverrides,
  AuthUiMessages,
} from "./message-types.js";
export type {
  AuthUiLocalizedMessageOverrides,
  AuthUiMessages,
} from "./message-types.js";

export interface AuthUiScopeDescriptor {
  scope: string;
  label?: string;
}

export interface AuthUiBranding {
  name: string;
  logoUrl?: string;
  homeUrl?: string;
  themeStorageKey?: string;
  localeStorageKey?: string;
}

export interface AuthUiRoleDescriptor {
  role: string;
  label: string;
  patAllowed: boolean;
  passAllowed: boolean;
  deviceAllowed: boolean;
  effective: boolean;
  implies: string[];
}

export interface AuthUiScopeConfig {
  scope: string;
  label: string;
  roles: AuthUiRoleDescriptor[];
  orderedRoles: string[];
  flatRoles: string[];
  manageRole?: string;
  canManage: boolean;
}

export interface AuthUiAssets {
  js: string;
  css: string;
}

export interface AuthUiServerOptions {
  auth: AuthEngine;
  oidc: OidcManager;
  branding: AuthUiBranding;
  scopeCatalog(
    principal: Principal,
    locale: string,
  ): Promise<AuthUiScopeDescriptor[]> | AuthUiScopeDescriptor[];
  formatScope?(scope: string, locale: string): string;
  formatRole?(scope: string, role: string, locale: string): string;
  messages?: AuthUiLocalizedMessageOverrides | Partial<AuthUiMessages>;
  locales?: string[];
  defaultLocale?: string;
  passwordResetAvailable?: boolean;
  passwordPolicy?: () => Partial<PasswordPolicy> | undefined;
  updatePasswordPolicy?(
    input: Partial<PasswordPolicy>,
  ): Promise<PasswordPolicy> | PasswordPolicy;
  assets?: AuthUiAssets;
  resolveJoinRedirect?(input: {
    kind: "invite" | "pass" | "device";
    grants?: Array<{ scope: string; roles: string[] }>;
    deviceId?: string;
    params?: Record<string, string>;
    principal: Principal;
  }): string | undefined;
}

function jsonResponse(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</gu, "\\u003c");
}

function localeOf(
  req: IncomingMessage,
  supported: readonly string[],
  fallback: string,
): string {
  const header = req.headers["accept-language"] ?? "";
  const accepted = header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const qParam = params.find((param) => param.trim().startsWith("q="));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return {
        tag: (tag ?? "").toLowerCase(),
        q: Number.isFinite(q) ? q : 0,
        index,
      };
    })
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of accepted) {
    const exact = supported.find((locale) => locale.toLowerCase() === tag);
    if (exact) return exact;
    const partial = supported.find((locale) =>
      tag.startsWith(`${locale.toLowerCase()}-`),
    );
    if (partial) return partial;
  }
  return fallback;
}

async function readBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
  const body = await readJsonBody(req);
  if (body === "too_large") {
    jsonResponse(res, 413, { error: "body_too_large" }, BODY_TOO_LARGE_HEADERS);
    return undefined;
  }
  if (body === "invalid") {
    jsonResponse(res, 400, { error: "invalid_request" });
    return undefined;
  }
  return typeof body === "object" ? body : undefined;
}

async function asset(file: string): Promise<string> {
  return readFile(new URL(`../dist/browser/${file}`, import.meta.url), "utf8");
}

function writeJsonAsset(
  res: ServerResponse,
  content: string,
  type: string,
): void {
  res.writeHead(200, {
    "Content-Type": type,
    "Cache-Control": "no-store",
  });
  res.end(content);
}

function scopeConfig(
  policy: AuthPolicy,
  principal: Principal,
  descriptor: AuthUiScopeDescriptor,
  options: AuthUiServerOptions,
  locale: string,
): AuthUiScopeConfig {
  const scope = descriptor.scope;
  const roles = validRolesForScope(policy, scope).map((role) => ({
    role,
    label: options.formatRole?.(scope, role, locale) ?? role,
    patAllowed: policy.patAllowed(scope, role),
    passAllowed:
      !isAuthMethodScope(scope) && !isAdminGrant(policy, scope, role),
    deviceAllowed:
      !isAuthMethodScope(scope) && !isAdminGrant(policy, scope, role),
    effective: options.auth.can(principal, scope, role),
    implies: [
      ...expandScopeRoles(policy, scope, new Set([role]), false),
    ].filter((candidate) => candidate !== role),
  }));
  const manageRole = manageRoleForScope(policy, scope);
  const spec = specForScope(policy, scope);
  return {
    scope,
    orderedRoles: [...(spec?.ordered ?? [])],
    flatRoles: [...(spec?.flat ?? [])],
    label:
      descriptor.label ??
      options.formatScope?.(scope, locale) ??
      descriptor.scope,
    roles,
    ...(manageRole ? { manageRole } : {}),
    canManage: options.auth.canManageScope(principal, scope),
  };
}

// Fully static so it can be allowlisted by a single CSP hash: the storage
// key is read from a data attribute instead of being interpolated.
export function authUiThemeScript(): string {
  return '(function(){try{var key=document.documentElement.dataset.themeKey||"";var pref=key?localStorage.getItem(key):null;var dark=pref==="dark"||((!pref||pref==="system")&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",dark)}catch{}})()';
}

export function createAuthUiHandler(options: AuthUiServerOptions) {
  const auth = options.auth;
  const supportedLocales = options.locales ?? ["en", "fr"];

  async function uiConfig(principal: Principal, locale: string) {
    const catalog = await options.scopeCatalog(principal, locale);
    const withFamilyScopes = [...catalog];
    const families = Object.keys(auth.policy.roles).filter(
      (scope) =>
        scope.endsWith(":") &&
        (!isAuthMethodScope(scope) || scope === AUTH_OIDC_SCOPE_PREFIX),
    );
    for (const family of families) {
      if (withFamilyScopes.some((descriptor) => descriptor.scope === family)) {
        continue;
      }
      const firstConcrete = withFamilyScopes.findIndex((descriptor) =>
        descriptor.scope.startsWith(family),
      );
      const descriptor = { scope: family };
      if (firstConcrete >= 0)
        withFamilyScopes.splice(firstConcrete, 0, descriptor);
      else withFamilyScopes.push(descriptor);
    }
    const scopes = withFamilyScopes
      .map((descriptor) =>
        scopeConfig(auth.policy, principal, descriptor, options, locale),
      )
      .filter(
        (scope) =>
          scope.canManage || scope.roles.some((role) => role.effective),
      );
    const user = principal.user
      ? Object.fromEntries(
          Object.entries(principal.user).filter(
            ([key]) => key !== "sessionHash",
          ),
        )
      : undefined;
    return {
      user,
      device: principal.device,
      passes: principal.passes ?? [],
      providers: options.oidc.listProviders().map((provider) => ({
        ...provider,
        signInAllowed: auth.can(
          principal.user ? { user: principal.user } : {},
          oidcSignInScope(provider.id),
          AUTH_OIDC_SIGN_IN_ROLE,
        ),
      })),
      publicLocalSignup: auth.can(
        {},
        AUTH_METHOD_SCOPE,
        AUTH_LOCAL_PASSWORD_ROLE,
      ),
      passwordResetAvailable: options.passwordResetAvailable === true,
      passwordPolicy: normalizePasswordPolicy(options.passwordPolicy?.()),
      canUseLocalPassword: principal.user
        ? auth.can(
            { user: principal.user },
            AUTH_METHOD_SCOPE,
            AUTH_LOCAL_PASSWORD_ROLE,
          )
        : true,
      isAdmin: auth.isAdmin(principal),
      canManageAnyScope: auth.canManageAnyScope(principal),
      scopes,
      patScopes: scopes
        .map((scope) => ({
          scope: scope.scope,
          label: scope.label,
          roles: scope.roles.filter(
            (role) => role.patAllowed && role.effective,
          ),
        }))
        .filter((scope) => scope.roles.length > 0),
    };
  }

  function pageHtml(
    req: IncomingMessage,
    page: string,
    url: URL,
    locale: string,
  ): string {
    const query = Object.fromEntries(url.searchParams.entries());
    const bootstrap = {
      page,
      path: url.pathname,
      query,
      locale,
      branding: options.branding,
      locales: supportedLocales,
      messages: options.messages ?? {},
    };
    const title = `${options.branding.name} — ${page}`;
    return `<!doctype html>
<html lang="${escapeHtml(locale)}" data-theme-key="${escapeHtml(options.branding.themeStorageKey ?? "")}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <script>${authUiThemeScript()}</script>
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="/auth/assets/auth-ui.css">
</head>
<body data-page="${escapeHtml(page)}">
  <script type="application/json" id="auth-ui-bootstrap">${safeJson(bootstrap)}</script>
  <div id="auth-ui-root"><div class="auth-ui-loading">Loading…</div></div>
  <script type="module" src="/auth/assets/auth-ui.js"></script>
</body>
</html>`;
  }

  return async function handleAuthUi(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    principal: Principal,
  ): Promise<boolean> {
    const pathname = url.pathname;
    const method = req.method ?? "GET";
    const locales = supportedLocales;
    const locale = localeOf(
      req,
      locales,
      options.defaultLocale ?? locales[0] ?? "en",
    );

    if (pathname === "/auth/assets/auth-ui.js" && method === "GET") {
      try {
        writeJsonAsset(
          res,
          options.assets?.js || (await asset("auth-ui.js")),
          "text/javascript; charset=utf-8",
        );
      } catch {
        jsonResponse(res, 404, { error: "auth_ui_assets_not_built" });
      }
      return true;
    }
    if (pathname === "/auth/assets/auth-ui.css" && method === "GET") {
      try {
        writeJsonAsset(
          res,
          options.assets?.css || (await asset("auth-ui.css")),
          "text/css; charset=utf-8",
        );
      } catch {
        jsonResponse(res, 404, { error: "auth_ui_assets_not_built" });
      }
      return true;
    }
    if (pathname === "/api/auth/ui/config" && method === "GET") {
      const requestedLocale = url.searchParams.get("locale") ?? "";
      const configLocale = locales.includes(requestedLocale)
        ? requestedLocale
        : locale;
      jsonResponse(res, 200, await uiConfig(principal, configLocale));
      return true;
    }
    if (
      authMutationRequiresElevation(method, pathname) &&
      principal.user &&
      !isElevatedUser(principal.user)
    ) {
      jsonResponse(res, 403, { error: "elevation_required" });
      return true;
    }

    if (pathname === "/api/auth/ui/password-policy" && method === "PATCH") {
      if (!auth.isAdmin(principal)) {
        jsonResponse(res, 403, { error: "forbidden" });
        return true;
      }
      if (!options.updatePasswordPolicy) {
        jsonResponse(res, 404, { error: "not_found" });
        return true;
      }
      const body = (await readBody(req, res)) as
        Record<string, unknown> | undefined;
      if (!body) return true;
      const input =
        body.passwordPolicy &&
        typeof body.passwordPolicy === "object" &&
        !Array.isArray(body.passwordPolicy)
          ? (body.passwordPolicy as Partial<PasswordPolicy>)
          : (body as Partial<PasswordPolicy>);
      const passwordPolicy = await options.updatePasswordPolicy(input);
      jsonResponse(res, 200, {
        passwordPolicy: normalizePasswordPolicy(passwordPolicy),
      });
      return true;
    }
    if (pathname === "/api/auth/ui/join-info" && method === "POST") {
      const body = (await readBody(req, res)) as
        | {
            kind?: "invite" | "pass" | "device";
            secret?: string;
          }
        | undefined;
      if (!body) return true;
      if (!body.kind || typeof body.secret !== "string") {
        jsonResponse(res, 400, { error: "invalid_request" });
        return true;
      }
      if (body.kind === "invite") {
        const preview = auth.previewInvite(body.secret);
        if (!preview.ok) {
          jsonResponse(res, 200, { valid: false, error: preview.error });
          return true;
        }
        jsonResponse(res, 200, {
          valid: true,
          label: preview.invite.label,
          grants: preview.invite.grants,
          localSignup: auth.allowsLocalSignupForInvite(body.secret),
          oidcProviders: options.oidc
            .listProviders()
            .filter((provider) =>
              auth.allowsOidcSignupForInvite(body.secret!, provider.id),
            )
            .map((provider) => provider.id),
        });
        return true;
      }
      if (body.kind === "pass") {
        const preview = auth.previewPass(body.secret);
        jsonResponse(
          res,
          200,
          preview.ok
            ? { valid: true, label: preview.pass.label }
            : { valid: false, error: preview.error },
        );
        return true;
      }
      const preview = auth.previewPairing(body.secret);
      jsonResponse(
        res,
        200,
        preview.ok
          ? { valid: true, label: preview.pairing.label }
          : { valid: false, error: preview.error },
      );
      return true;
    }
    if (pathname === "/api/auth/ui/resolve-join" && method === "POST") {
      const body = (await readBody(req, res)) as
        | {
            kind?: "invite" | "pass" | "device";
            grants?: Array<{ scope: string; roles: string[] }>;
            deviceId?: string;
            params?: Record<string, string>;
          }
        | undefined;
      if (!body) return true;
      if (!body.kind) {
        jsonResponse(res, 400, { error: "invalid_request" });
        return true;
      }
      const redirect = options.resolveJoinRedirect?.({
        kind: body.kind,
        ...(body.grants ? { grants: body.grants } : {}),
        ...(body.deviceId ? { deviceId: body.deviceId } : {}),
        ...(body.params ? { params: body.params } : {}),
        principal,
      });
      jsonResponse(res, 200, { redirect: redirect ?? "/" });
      return true;
    }
    const pageMatch =
      /^\/auth\/(login|join|account|access|access-locks|users|tokens|groups|devices|invites|temporary-access)(?:\/[^/]+)?\/?$/u.exec(
        pathname,
      );
    if (method === "GET" && pageMatch) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(pageHtml(req, pageMatch[1]!, url, locale));
      return true;
    }
    return false;
  };
}
