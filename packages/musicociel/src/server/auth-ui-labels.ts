import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Locale = "en" | "fr";
type Messages = Record<string, string>;

const catalogs: Partial<Record<Locale, Messages>> = {};

function catalog(locale: string): Messages {
  const normalized: Locale = locale === "fr" ? "fr" : "en";
  const existing = catalogs[normalized];
  if (existing) return existing;
  const candidates = [
    new URL(`./messages/${normalized}.json`, import.meta.url),
    new URL(`../../../../messages/${normalized}.json`, import.meta.url),
  ];
  for (const candidate of candidates) {
    const path = fileURLToPath(candidate);
    if (!existsSync(path)) continue;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Messages;
    catalogs[normalized] = parsed;
    return parsed;
  }
  catalogs[normalized] = {};
  return {};
}

function text(
  key: string,
  locale: string | undefined,
  params: Record<string, string> = {},
): string {
  const template = catalog(locale ?? "en")[key] ?? catalog("en")[key] ?? key;
  return template.replaceAll(
    /\{(\w+)\}/gu,
    (_, name: string) => params[name] ?? "",
  );
}

export function serverRightLabel(
  role: string,
  scope = "",
  locale?: string,
): string {
  switch (role) {
    case "admin":
      return text("rightAdmin", locale);
    case "createLibraries":
      return text("rightCreateLibraries", locale);
    case "createSessions":
      return text("rightCreateSessions", locale);
    case "viewer":
      return text("rightViewer", locale);
    case "editor":
      return text("rightEditor", locale);
    case "owner":
      return text("rightOwner", locale);
    case "git_pull":
      return text("rightGitPull", locale);
    case "git_push":
      return text("rightGitPush", locale);
    case "git_push_force":
      return text("rightGitPushForce", locale);
    case "follower":
      return text("rightFollower", locale);
    case "operator":
      return text("rightOperator", locale);
    case "host":
      return text("rightHost", locale);
    case "output":
      return text("rightDisplayOutput", locale);
    case "cast":
      return text("rightCast", locale);
    case "localPassword":
      return text("rightLocalPassword", locale);
    case "signIn":
      return text("rightOidcSignIn", locale, {
        provider: scope.startsWith("auth:oidc:")
          ? scope.slice("auth:oidc:".length)
          : "",
      });
    default:
      return role;
  }
}

export function serverScopeLabel(
  scope: string,
  name = "",
  locale?: string,
): string {
  if (scope === "server") return text("scopeServer", locale);
  if (scope === "auth") return text("scopeAuthentication", locale);
  if (scope === "library:") return text("scopeAllLibraries", locale);
  if (scope === "session:") return text("scopeAllSessions", locale);
  if (scope === "display:") return text("scopeAllDisplays", locale);
  if (scope === "displayGroup:") return text("scopeAllDisplayGroups", locale);
  if (scope === "auth:oidc:") return text("scopeAllOidcProviders", locale);
  if (scope.startsWith("auth:oidc:"))
    return text("scopeOidcProviderName", locale, {
      name: name || scope.slice("auth:oidc:".length),
    });
  if (scope.startsWith("library:"))
    return text("scopeLibraryName", locale, {
      name: name || scope.slice("library:".length),
    });
  if (scope.startsWith("session:"))
    return text("scopeSessionName", locale, {
      name: name || scope.slice("session:".length),
    });
  if (scope.startsWith("display:"))
    return text("scopeDisplayName", locale, {
      name: name || scope.slice("display:".length),
    });
  if (scope.startsWith("displayGroup:"))
    return text("scopeDisplayGroupName", locale, {
      name: name || scope.slice("displayGroup:".length),
    });
  return scope;
}
