import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AccountStore } from "../src/accounts.js";
import {
  groupSubject,
  userSubject,
  type AuthPolicy,
  type AccountUserInfo,
  type Principal,
} from "../src/index.js";
import { createAuth, createDirectory } from "../src/server.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mc-directory-"));
  dirs.push(dir);
  return dir;
}

function principal(id: string): Principal {
  return { user: { id, name: id, identities: [], groups: [] } };
}

function makeTestPolicy(): AuthPolicy {
  return {
    roles: {
      server: { flat: ["admin", "createLibraries", "createSessions"] },
      "library:": {
        ordered: ["viewer", "editor", "owner"],
        manageRole: "owner",
      },
      "session:": {
        ordered: ["follower", "operator", "host"],
        manageRole: "host",
      },
      "display:": { flat: ["output"] },
      "displayGroup:": { flat: ["cast"] },
    },
    admin: { scope: "server", role: "admin" },
    patAllowed: () => true,
  };
}

function account(
  id: string,
  name: string,
  extra: Partial<AccountUserInfo> = {},
): AccountUserInfo {
  return {
    id,
    name,
    identities: [],
    created: "2025-01-01T00:00:00.000Z",
    updated: "2025-01-01T00:00:00.000Z",
    ...extra,
  };
}

describe("auth permission directory", () => {
  it("shows stable identifiers to scope managers and full details to admins", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makeTestPolicy(),
    });
    const owner = principal("owner");
    const admin = principal("admin");
    await auth.grantSystem(userSubject("owner"), "library:hymns", ["owner"]);
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
    const group = await auth.createGroup(admin, "Choir");
    await auth.updateGroup(admin, group.id, {
      addMembers: [userSubject("owner")],
    });
    const { device } = await auth.createDeviceAsSystem("Front Screen");
    const users = [
      account("owner", "Library Owner", {
        localUsername: "owner",
        identities: [
          { provider: "oidc-example", subject: "owner-id", linkedAt: "now" },
        ],
      }),
      account("disabled", "Disabled Person", { disabled: true }),
    ];
    const accounts = {
      listUsers: () => users,
      getUser: (id: string) => users.find((candidate) => candidate.id === id),
    } as unknown as AccountStore;
    const directory = createDirectory({ auth, accounts });
    const params = { q: "", offset: 0, limit: 50 };

    expect(auth.canManageAnyScope(owner)).toBe(true);
    expect(auth.canManageAnyScope(admin)).toBe(true);
    expect(auth.canManageAnyScope(principal("unprivileged"))).toBe(false);
    expect(
      auth.canManageAnyScope({
        ...owner,
        patId: "pat",
        patScopes: [],
      }),
    ).toBe(false);

    const ownerPage = directory.list(
      owner,
      ["user", "group", "device"],
      params,
    );
    const ownerUser = ownerPage.items.find(
      (entry) => entry.subject === "user:owner",
    );
    expect(ownerUser).toEqual({
      subject: "user:owner",
      kind: "user",
      name: "Library Owner",
      details: { stableId: "owner" },
    });
    expect(
      ownerPage.items.find((entry) => entry.subject === `group:${group.id}`),
    ).toMatchObject({ name: "Choir", kind: "group" });
    expect(
      ownerPage.items.find((entry) => entry.subject === `device:${device.id}`),
    ).toMatchObject({ name: "Front Screen", kind: "device" });
    expect(
      ownerPage.items
        .filter((entry) => entry.kind !== "user")
        .every((entry) => entry.details === undefined),
    ).toBe(true);

    const adminPage = directory.list(
      admin,
      ["user", "group", "device"],
      params,
    );
    expect(
      adminPage.items.find((entry) => entry.subject === "user:owner")?.details,
    ).toEqual({
      stableId: "owner",
      localUsername: "owner",
      providers: ["oidc-example"],
    });
    expect(
      adminPage.items.find((entry) => entry.subject === `group:${group.id}`)
        ?.details,
    ).toEqual({ memberCount: 1 });
    expect(
      adminPage.items.find((entry) => entry.subject === `device:${device.id}`)
        ?.details,
    ).toEqual({ code: device.code });

    expect(
      directory.list(admin, ["user"], { ...params, q: "local:owner" }).items,
    ).toContainEqual(expect.objectContaining({ subject: "user:owner" }));
    expect(
      directory.list(admin, ["user"], { ...params, q: "oidc-example" }).items,
    ).toContainEqual(expect.objectContaining({ subject: "user:owner" }));
    expect(
      directory.list(admin, ["group"], { ...params, q: "members" }).items,
    ).toContainEqual(expect.objectContaining({ subject: `group:${group.id}` }));
    expect(
      directory.list(admin, ["device"], { ...params, q: device.code }).items,
    ).toContainEqual(
      expect.objectContaining({ subject: `device:${device.id}` }),
    );
    expect(directory.list(admin, ["pass"], params).items).toEqual([
      { subject: "pass", kind: "pass", name: "pass" },
    ]);
    expect(
      directory.list(admin, ["pass"], { ...params, q: "pass" }).items,
    ).toEqual([{ subject: "pass", kind: "pass", name: "pass" }]);
  });

  it("excludes disabled users from listing but resolves known, anonymous, and unknown subjects", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makeTestPolicy(),
    });
    const owner = principal("owner");
    await auth.grantSystem(userSubject("owner"), "library:hymns", ["owner"]);
    const users = [
      account("owner", "Library Owner"),
      account("disabled", "Former Member", { disabled: true }),
    ];
    const accounts = {
      listUsers: () => users,
      getUser: (id: string) => users.find((candidate) => candidate.id === id),
    } as unknown as AccountStore;
    const directory = createDirectory({ auth, accounts });

    expect(
      directory.list(owner, ["user"], { q: "", offset: 0, limit: 50 }).items,
    ).toEqual([
      {
        subject: "user:owner",
        kind: "user",
        name: "Library Owner",
        details: { stableId: "…owner" },
      },
      {
        subject: "user",
        kind: "user",
        name: "user",
      },
    ]);
    expect(
      directory.resolve(owner, [
        "user:disabled",
        "anonymous",
        "user",
        "device",
        "pass",
        "user:missing",
        "device:missing",
      ]),
    ).toEqual([
      {
        subject: "user:disabled",
        kind: "user",
        name: "Former Member",
        details: { stableId: "…disabled" },
      },
      {
        subject: "anonymous",
        kind: "anonymous",
        name: "anonymous",
      },
      { subject: "user", kind: "user", name: "user" },
      { subject: "device", kind: "device", name: "device" },
      { subject: "pass", kind: "pass", name: "pass" },
      { subject: "user:missing", kind: "user", name: "Unknown" },
      { subject: "device:missing", kind: "device", name: "Unknown" },
    ]);
  });

  it("rejects directory access for non-managers and PATs", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makeTestPolicy(),
    });
    const directory = createDirectory({
      auth,
      accounts: {
        listUsers: () => [],
        getUser: () => undefined,
      } as unknown as AccountStore,
    });
    const params = { q: "", offset: 0, limit: 10 };

    expect(() =>
      directory.list(principal("visitor"), ["user"], params),
    ).toThrow("forbidden");
    expect(() =>
      directory.list(
        { ...principal("visitor"), patId: "pat", patScopes: [] },
        ["user"],
        params,
      ),
    ).toThrow("forbidden");
  });
  it("hides fully locked subjects from scoped discovery for non-admin managers", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makeTestPolicy(),
    });
    const owner = principal("owner");
    const admin = principal("admin");
    await auth.grantSystem(userSubject("owner"), "library:hymns", ["owner"]);
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
    const users = [
      account("owner", "Library Owner"),
      account("alice", "Alice"),
    ];
    const accounts = {
      listUsers: () => users,
      getUser: (id: string) => users.find((candidate) => candidate.id === id),
    } as unknown as AccountStore;
    const directory = createDirectory({ auth, accounts });
    const params = { q: "", offset: 0, limit: 50 };

    await auth.createAccessLock(admin, {
      scope: "library:",
      role: "editor",
      subject: "user:alice",
    });
    const ownerSubjects = directory
      .list(owner, ["user"], params, "library:hymns")
      .items.map((entry) => entry.subject);
    expect(ownerSubjects).toContain("user:owner");
    expect(ownerSubjects).toContain("user:alice");

    const adminSubjects = directory
      .list(admin, ["user"], params, "library:hymns")
      .items.map((entry) => entry.subject);
    expect(adminSubjects).toContain("user:alice");

    const lockedGroup = await auth.createGroup(admin, "Locked group");
    await auth.updateGroup(admin, lockedGroup.id, {
      addMembers: [userSubject("alice")],
    });
    await auth.createAccessLock(admin, {
      scope: "library:",
      role: "viewer",
      subject: groupSubject(lockedGroup.id),
    });
    const groupLockSubjects = directory
      .list(owner, ["user", "group"], params, "library:hymns")
      .items.map((entry) => entry.subject);
    expect(groupLockSubjects).not.toContain("user:alice");
    expect(groupLockSubjects).not.toContain(groupSubject(lockedGroup.id));
    expect(groupLockSubjects).toContain("user:owner");
    await auth.deleteAccessLock(
      admin,
      auth
        .listAccessLocks(admin)
        .find((lock) => lock.subject === groupSubject(lockedGroup.id))!.id,
    );

    await auth.createAccessLock(admin, {
      scope: "library:",
      role: "viewer",
      subject: "user",
    });
    expect(
      directory.list(owner, ["user"], params, "library:hymns").items,
    ).toEqual([]);
  });
});
