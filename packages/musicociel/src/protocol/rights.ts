import { sha256 } from "@musicociel/publication/client";

export const SERVER_ROLES = [
  "admin",
  "createLibraries",
  "createSessions",
] as const;
export const LIBRARY_ORDERED_ROLES = ["viewer", "editor", "owner"] as const;
export const LIBRARY_GIT_ROLES = ["git_pull", "git_push"] as const;
export const LIBRARY_ROLES = [
  ...LIBRARY_ORDERED_ROLES,
  ...LIBRARY_GIT_ROLES,
] as const;
export const SESSION_ROLES = ["follower", "operator", "host"] as const;
export const DISPLAY_ROLES = ["output"] as const;
export const DISPLAY_GROUP_ROLES = ["cast"] as const;

export type ServerRole = (typeof SERVER_ROLES)[number];
export type LibraryRole = (typeof LIBRARY_ROLES)[number];
export type SessionRole = (typeof SESSION_ROLES)[number];
export type DisplayRole = (typeof DISPLAY_ROLES)[number];
export type DisplayGroupRole = (typeof DISPLAY_GROUP_ROLES)[number];

export type ScopeKind =
  "server" | "library" | "session" | "display" | "displayGroup";

export function scopeKind(scope: string): ScopeKind | undefined {
  if (scope === "server") return "server";
  if (/^library:.+$/u.test(scope)) return "library";
  if (/^session:.+$/u.test(scope)) return "session";
  if (/^display:.+$/u.test(scope)) return "display";
  if (/^displayGroup:.+$/u.test(scope)) return "displayGroup";
  return undefined;
}

export function rolesForScope(scope: string): readonly string[] {
  switch (scopeKind(scope)) {
    case "server":
      return SERVER_ROLES;
    case "library":
      return LIBRARY_ROLES;
    case "session":
      return SESSION_ROLES;
    case "display":
      return DISPLAY_ROLES;
    case "displayGroup":
      return DISPLAY_GROUP_ROLES;
    default:
      return [];
  }
}

export function libraryScope(name: string): string {
  return `library:${name}`;
}

export function personalLibraryName(userId: string): string {
  const hash = sha256(new TextEncoder().encode(userId));
  return `personal-${hash.slice(0, 32)}`;
}

export function isPersonalLibraryName(name: string): boolean {
  return /^personal-[0-9a-f]{32}$/iu.test(name);
}

export function sessionScope(room: string): string {
  return `session:${room}`;
}

export function displayScope(clientId: string): string {
  return `display:${clientId}`;
}

export function displayGroupScope(groupId: string): string {
  return `displayGroup:${groupId}`;
}

export function clientAllowed(scope: string, role: string): boolean {
  const kind = scopeKind(scope);
  if (kind === "server") return role === "createSessions";
  if (kind === "library") return role === "viewer" || role === "editor";
  if (kind === "session")
    return role === "follower" || role === "operator" || role === "host";
  if (kind === "display") return role === "output";
  if (kind === "displayGroup") return role === "cast";
  return false;
}

export interface MusicocielPolicyOptions {
  /** Whether library owners (non-admin) may grant `anonymous` viewer access. */
  isPublicLibrariesAllowed?: () => boolean;
  /** Whether library owners (non-admin) may grant `git_pull` / `git_push` access. */
  isGitAccessAllowed?: () => boolean;
  /** Returns all display group IDs currently casting `room`. */
  getDisplayGroupsForRoom?: (room: string) => readonly string[];
  /** Returns all display client IDs belonging to groups currently casting `room`. */
  getDisplayClientsForRoom?: (room: string) => readonly string[];
  isDisplayGroupMember?: (clientId: string) => boolean;
}

export function createMusicocielAuthPolicy(
  options: MusicocielPolicyOptions = {},
) {
  return {
    roles: {
      server: { flat: SERVER_ROLES, manageRole: "admin" },
      "library:": {
        ordered: LIBRARY_ORDERED_ROLES,
        flat: LIBRARY_GIT_ROLES,
        implies: { git_push: ["git_pull"] },
        manageRole: "owner",
      },
      "session:": { ordered: SESSION_ROLES, manageRole: "host" },
      "display:": { flat: DISPLAY_ROLES, adminImplies: false },
      "displayGroup:": { flat: DISPLAY_GROUP_ROLES, adminImplies: true },
    },
    admin: { scope: "server", role: "admin" },
    restrict(principal: unknown, scope: string): boolean {
      const name = scope.startsWith("library:") ? scope.slice(8) : "";
      if (!isPersonalLibraryName(name)) return false;
      const userId = (principal as { user?: { id?: string } } | null)?.user?.id;
      return !userId || personalLibraryName(userId) !== name;
    },
    passAllowed(scope: string, role: string): boolean {
      const kind = scopeKind(scope);
      if (kind === "library") return role === "viewer";
      if (kind === "session") return role === "follower" || role === "operator";
      return false;
    },
    clientAllowed(scope: string, role: string): boolean {
      return clientAllowed(scope, role);
    },
    canAssignSubject<P>(
      actor: P,
      targetSubject: string,
      scope: string,
      role: string,
      can: (principal: P, scope: string, role: string) => boolean,
    ): boolean {
      const isGitRole = role === "git_pull" || role === "git_push";
      if (targetSubject === "anonymous") {
        if (role === "git_push") return false;
        if (can(actor, "server", "admin")) return true;
        if (scopeKind(scope) !== "library") return false;
        if (role === "viewer") {
          return Boolean(options.isPublicLibrariesAllowed?.());
        }
        if (role === "git_pull") {
          return Boolean(
            options.isPublicLibrariesAllowed?.() &&
            options.isGitAccessAllowed?.(),
          );
        }
        return false;
      }
      if (isGitRole) {
        if (can(actor, "server", "admin")) return true;
        return Boolean(
          options.isGitAccessAllowed?.() && scopeKind(scope) === "library",
        );
      }
      return true;
    },
    dynamicCan<P>(
      principal: P,
      scope: string,
      role: string,
      baseCan: (principal: P, scope: string, role: string) => boolean,
      can: (principal: P, scope: string, role: string) => boolean,
    ): boolean {
      const clientId =
        typeof principal === "object" &&
        principal !== null &&
        "client" in principal
          ? (principal as { client?: { id?: string } }).client?.id
          : undefined;
      if (
        role === "output" &&
        clientId &&
        scope === displayScope(clientId) &&
        options.isDisplayGroupMember?.(clientId)
      ) {
        return true;
      }
      if (scopeKind(scope) !== "session") return false;
      // Booth operator rule: displayGroup:<id>:cast grants temporary `operator`
      // (and implied `follower`), NEVER `host`, while the session is cast.
      if (role !== "follower" && role !== "operator") return false;
      const room = scope.slice("session:".length);
      if (role === "follower") {
        const displayClientIds = options.getDisplayClientsForRoom?.(room) ?? [];
        for (const clientId of displayClientIds) {
          if (can(principal, displayScope(clientId), "output")) {
            return true;
          }
        }
      }
      const groupIds = options.getDisplayGroupsForRoom?.(room) ?? [];
      for (const groupId of groupIds) {
        if (baseCan(principal, displayGroupScope(groupId), "cast")) {
          return true;
        }
      }
      return false;
    },
  };
}
