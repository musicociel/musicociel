import type { AccountStore } from "./accounts.js";
import type { AccountUserInfo, DeviceInfo, Principal } from "./index.js";
import type { AuthEngine, ListedGroup } from "./server.js";
import { paginate, type Page, type PageParams } from "./pagination.js";

export type DirectoryKind = "user" | "group" | "device" | "anonymous" | "pass";

export interface DirectoryEntry {
  subject: string;
  kind: DirectoryKind;
  name: string;
  details?: {
    memberCount?: number;
    code?: string;
    localUsername?: string;
    providers?: string[];
    stableId?: string;
  };
}

function userDetails(
  user: AccountUserInfo,
  includeDetails: boolean,
): NonNullable<DirectoryEntry["details"]> {
  const localUsername = user.localUsername;
  const providers = user.identities.map((identity) => identity.provider);
  const providerSummary = user.identities
    .map(
      (identity) =>
        `${identity.provider}:${identity.username ?? identity.subject.slice(-8)}`,
    )
    .join(", ");
  return {
    stableId: localUsername ?? (providerSummary || `…${user.id.slice(-8)}`),
    ...(includeDetails && localUsername ? { localUsername } : {}),
    ...(includeDetails && providers.length > 0 ? { providers } : {}),
  };
}

function userEntry(
  user: AccountUserInfo,
  includeDetails: boolean,
): DirectoryEntry {
  return {
    subject: `user:${user.id}`,
    kind: "user",
    name: user.name || user.localUsername || "Unknown",
    details: userDetails(user, includeDetails),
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
  device: DeviceInfo,
  includeDetails: boolean,
): DirectoryEntry {
  return {
    subject: `device:${device.id}`,
    kind: "device",
    name: device.label,
    ...(includeDetails
      ? {
          details: {
            code: device.code,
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
    details?.code,
    details?.stableId,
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
  if (subject === "user") return "user";
  if (subject === "device") return "device";
  const prefix = subject.slice(0, subject.indexOf(":"));
  if (prefix === "user" || prefix === "group" || prefix === "device") {
    return prefix;
  }
  return "anonymous";
}

function lockSelectorCovers(selector: string, subject: string): boolean {
  if (selector === subject) return true;
  if (selector === "user") return subject.startsWith("user:");
  if (selector === "device") return subject.startsWith("device:");
  if (selector === "pass") return subject === "pass";
  return false;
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
    scope?: string,
  ): DirectoryEntry[] {
    ensureCanManage(auth, principal);
    const includeDetails =
      auth.isAuthActor(principal) && auth.isAdmin(principal);
    const wanted = new Set(kinds);
    const result: DirectoryEntry[] = [];
    if (wanted.has("user")) {
      result.push({
        subject: "user",
        kind: "user",
        name: "user",
      });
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
    if (wanted.has("device")) {
      result.push({
        subject: "device",
        kind: "device",
        name: "device",
      });
      result.push(
        ...auth
          .listDevicesAsSystem()
          .map((device) => clientEntry(device, includeDetails)),
      );
    }
    if (wanted.has("anonymous")) {
      result.push({
        subject: "anonymous",
        kind: "anonymous",
        name: "anonymous",
      });
    }
    if (wanted.has("pass")) {
      result.push({
        subject: "pass",
        kind: "pass",
        name: "pass",
      });
    }
    const order: Record<DirectoryKind, number> = {
      user: 0,
      group: 1,
      device: 2,
      anonymous: 3,
      pass: 4,
    };
    const sorted = result.sort(
      (a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name),
    );
    if (!scope) return sorted;
    const lockedSelectors = auth.lockedDirectorySubjects(principal, scope);
    if (lockedSelectors.includes("*")) return [];
    return sorted.filter(
      (entry) =>
        !lockedSelectors.some((selector) =>
          lockSelectorCovers(selector, entry.subject),
        ),
    );
  }

  return {
    list(
      principal: Principal,
      kinds: readonly DirectoryKind[],
      params: PageParams,
      scope?: string,
    ): Page<DirectoryEntry> {
      return paginate(entries(principal, kinds, scope), params, searchText);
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
      const devices = new Map(
        auth
          .listDevicesAsSystem()
          .map((device) => [device.id, device] as const),
      );
      return subjects.map((subject) => {
        if (subject === "anonymous") {
          return {
            subject,
            kind: "anonymous",
            name: "anonymous",
          };
        }
        if (subject === "user") {
          return { subject, kind: "user", name: "user" };
        }
        if (subject === "device") {
          return { subject, kind: "device", name: "device" };
        }
        if (subject === "pass") {
          return { subject, kind: "pass", name: "pass" };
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
        if (subject.startsWith("device:")) {
          const device = devices.get(id);
          return device
            ? clientEntry(device, includeDetails)
            : { subject, kind: "device", name: "Unknown" };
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
