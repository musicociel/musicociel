import type { AccountStore } from "./accounts.js";
import type { AccountUserInfo, ClientInfo, Principal } from "./index.js";
import type { AuthEngine, ListedGroup } from "./server.js";
import { paginate, type Page, type PageParams } from "./pagination.js";

export type DirectoryKind = "user" | "group" | "client" | "anonymous";

export interface DirectoryEntry {
  subject: string;
  kind: DirectoryKind;
  name: string;
  details?: {
    memberCount?: number;
    clientKind?: "display" | "tablet" | "client";
    code?: string;
    localUsername?: string;
    providers?: string[];
  };
}

function userDetails(
  user: AccountUserInfo,
): DirectoryEntry["details"] | undefined {
  const localUsername = user.localUsername;
  const providers = user.identities.map((identity) => identity.provider);
  if (!localUsername && providers.length === 0) return undefined;
  return {
    ...(localUsername ? { localUsername } : {}),
    ...(providers.length > 0 ? { providers } : {}),
  };
}

function userEntry(
  user: AccountUserInfo,
  includeDetails: boolean,
): DirectoryEntry {
  const details = includeDetails ? userDetails(user) : undefined;
  return {
    subject: `user:${user.id}`,
    kind: "user",
    name: user.name || user.localUsername || "Unknown",
    ...(details ? { details } : {}),
  };
}

function groupEntry(
  group: ListedGroup,
  includeDetails: boolean,
): DirectoryEntry {
  return {
    subject: `group:${group.id}`,
    kind: "group",
    name: group.name,
    ...(includeDetails
      ? { details: { memberCount: group.members.length } }
      : {}),
  };
}

function clientEntry(
  client: ClientInfo,
  includeDetails: boolean,
): DirectoryEntry {
  const clientKind =
    client.kind === "display" || client.kind === "tablet"
      ? client.kind
      : "client";
  return {
    subject: `client:${client.id}`,
    kind: "client",
    name: client.label,
    ...(includeDetails
      ? {
          details: {
            clientKind,
            code: client.code,
          },
        }
      : {}),
  };
}

function searchText(entry: DirectoryEntry): string {
  const details = entry.details;
  return [
    entry.name,
    entry.kind,
    details?.memberCount !== undefined
      ? `${details.memberCount} members`
      : undefined,
    details?.clientKind,
    details?.code,
    details?.localUsername ? `local:${details.localUsername}` : undefined,
    ...(details?.providers ?? []),
  ]
    .filter((value): value is string => value !== undefined)
    .join(" ");
}

function ensureCanManage(auth: AuthEngine, principal: Principal): void {
  if (!auth.isAuthActor(principal) || !auth.canManageAnyScope(principal)) {
    throw Object.assign(new Error("forbidden"), { status: 403 });
  }
}

function kindFromSubject(subject: string): DirectoryKind {
  if (subject === "anonymous") return "anonymous";
  const prefix = subject.slice(0, subject.indexOf(":"));
  if (prefix === "user" || prefix === "group" || prefix === "client") {
    return prefix;
  }
  return "anonymous";
}

export function createDirectory({
  auth,
  accounts,
}: {
  auth: AuthEngine;
  accounts: AccountStore;
}) {
  function entries(
    principal: Principal,
    kinds: readonly DirectoryKind[],
  ): DirectoryEntry[] {
    ensureCanManage(auth, principal);
    const includeDetails =
      auth.isAuthActor(principal) && auth.isAdmin(principal);
    const wanted = new Set(kinds);
    const result: DirectoryEntry[] = [];
    if (wanted.has("user")) {
      result.push(
        ...accounts
          .listUsers()
          .filter((user) => !user.disabled)
          .map((user) => userEntry(user, includeDetails)),
      );
    }
    if (wanted.has("group")) {
      result.push(
        ...auth
          .listGroupsAsSystem()
          .map((group) => groupEntry(group, includeDetails)),
      );
    }
    if (wanted.has("client")) {
      result.push(
        ...auth
          .listClientsAsSystem()
          .map((client) => clientEntry(client, includeDetails)),
      );
    }
    const order: Record<DirectoryKind, number> = {
      user: 0,
      group: 1,
      client: 2,
      anonymous: 3,
    };
    return result.sort(
      (a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name),
    );
  }

  return {
    list(
      principal: Principal,
      kinds: readonly DirectoryKind[],
      params: PageParams,
    ): Page<DirectoryEntry> {
      return paginate(entries(principal, kinds), params, searchText);
    },
    resolve(
      principal: Principal,
      subjects: readonly string[],
    ): DirectoryEntry[] {
      ensureCanManage(auth, principal);
      const includeDetails =
        auth.isAuthActor(principal) && auth.isAdmin(principal);
      const users = new Map(
        accounts.listUsers().map((user) => [user.id, user] as const),
      );
      const groups = new Map(
        auth.listGroupsAsSystem().map((group) => [group.id, group] as const),
      );
      const clients = new Map(
        auth
          .listClientsAsSystem()
          .map((client) => [client.id, client] as const),
      );
      return subjects.map((subject) => {
        if (subject === "anonymous") {
          return {
            subject,
            kind: "anonymous",
            name: "Everyone (public)",
          };
        }
        const colon = subject.indexOf(":");
        const id = colon >= 0 ? subject.slice(colon + 1) : "";
        if (subject.startsWith("user:")) {
          const user = users.get(id);
          return user
            ? userEntry(user, includeDetails)
            : { subject, kind: "user", name: "Unknown" };
        }
        if (subject.startsWith("group:")) {
          const group = groups.get(id);
          return group
            ? groupEntry(group, includeDetails)
            : { subject, kind: "group", name: "Unknown" };
        }
        if (subject.startsWith("client:")) {
          const client = clients.get(id);
          return client
            ? clientEntry(client, includeDetails)
            : { subject, kind: "client", name: "Unknown" };
        }
        return {
          subject,
          kind: kindFromSubject(subject),
          name: "Unknown",
        };
      });
    },
  };
}
