export const SERVER_RIGHTS = [
  "admin",
  "edit",
  "createSessions",
  "display",
  "localSignup",
] as const;
export const LIBRARY_RIGHTS = ["view", "edit", "admin"] as const;
export const DISPLAY_RIGHTS = ["use"] as const;
export const SESSION_RIGHTS = [
  "view",
  "setSong",
  "setSlide",
  "editPlan",
  "listParticipants",
  "admin",
] as const;
export const DISPLAY_ASSIGNMENT_SESSION_RIGHT =
  "admin" satisfies (typeof SESSION_RIGHTS)[number];

export function hasDisplayAssignmentSessionRight(
  rights: readonly string[],
): boolean {
  return rights.includes(DISPLAY_ASSIGNMENT_SESSION_RIGHT);
}

export type ScopeKind = "server" | "library" | "session" | "display";

export function scopeKind(scope: string): ScopeKind | undefined {
  if (scope === "server") return "server";
  if (/^library:.+$/u.test(scope)) return "library";
  if (/^session:.+$/u.test(scope)) return "session";
  if (/^display:.+$/u.test(scope)) return "display";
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
    case "display":
      return DISPLAY_RIGHTS;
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
    if (right === "setSong") return ["setSlide", "view"];
    if (right === "admin")
      return SESSION_RIGHTS.filter((item) => item !== "admin");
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
  if (serverRights.has("admin")) {
    for (const right of rightsForScope(scope)) {
      if (kind === "server" && (right === "display" || right === "localSignup"))
        continue;
      effective.add(right);
    }
  } else if (kind === "library" && serverRights.has("edit")) {
    effective.add("edit");
    effective.add("view");
  }
  return effective;
}
