export const SERVER_RIGHTS = ["admin", "edit", "createSessions"] as const;
export const LIBRARY_RIGHTS = ["view", "edit", "admin"] as const;
export const SESSION_RIGHTS = [
  "view",
  "setSong",
  "setSlide",
  "editPlan",
  "listParticipants",
  "manageRights",
  "share",
] as const;

export type ScopeKind = "server" | "library" | "session";

export function scopeKind(scope: string): ScopeKind | undefined {
  if (scope === "server") return "server";
  if (/^library:.+$/u.test(scope)) return "library";
  if (/^session:.+$/u.test(scope)) return "session";
  return undefined;
}

export function rightsForScope(scope: string): readonly string[] {
  switch (scopeKind(scope)) {
    case "server":
      return SERVER_RIGHTS;
    case "library":
      return LIBRARY_RIGHTS;
    case "session":
      return SESSION_RIGHTS;
    default:
      return [];
  }
}

export function impliedRights(scope: string, right: string): string[] {
  const kind = scopeKind(scope);
  if (kind === "library") {
    if (right === "admin") return ["edit", "view"];
    if (right === "edit") return ["view"];
  }
  if (kind === "session") {
    if (right === "manageRights") return ["listParticipants", "view"];
    if (SESSION_RIGHTS.includes(right as (typeof SESSION_RIGHTS)[number]))
      return right === "view" ? [] : ["view"];
  }
  if (kind === "server" && right === "admin") return ["edit", "createSessions"];
  return [];
}

export function expandRights(
  scope: string,
  direct: ReadonlySet<string>,
  directIn: (scope: string) => ReadonlySet<string>,
): Set<string> {
  const kind = scopeKind(scope);
  const effective = new Set(direct);
  if (!kind) return effective;

  for (const right of direct)
    for (const implied of impliedRights(scope, right)) effective.add(implied);

  const serverRights = directIn("server");
  if (serverRights.has("admin"))
    for (const right of rightsForScope(scope)) effective.add(right);
  else if (kind === "library" && serverRights.has("edit")) {
    effective.add("edit");
    effective.add("view");
  }
  return effective;
}
