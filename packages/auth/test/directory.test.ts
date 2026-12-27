import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AccountStore } from "../src/accounts.js";
import {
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
    passAllowed: () => true,
    clientAllowed: () => true,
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
  it("shows only names to scope managers and details to admins", async () => {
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
    const { client } = await auth.createClientAsSystem(
      "Front Screen",
      "display",
    );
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
      ["user", "group", "client"],
      params,
    );
    const ownerUser = ownerPage.items.find(
      (entry) => entry.subject === "user:owner",
    );
    expect(ownerUser).toEqual({
      subject: "user:owner",
      kind: "user",
      name: "Library Owner",
    });
    expect(
      ownerPage.items.find((entry) => entry.subject === `group:${group.id}`),
    ).toMatchObject({ name: "Choir", kind: "group" });
    expect(
      ownerPage.items.find((entry) => entry.subject === `client:${client.id}`),
    ).toMatchObject({ name: "Front Screen", kind: "client" });
    expect(ownerPage.items.every((entry) => entry.details === undefined)).toBe(
      true,
    );

    const adminPage = directory.list(
      admin,
      ["user", "group", "client"],
      params,
    );
    expect(
      adminPage.items.find((entry) => entry.subject === "user:owner")?.details,
    ).toEqual({ localUsername: "owner", providers: ["oidc-example"] });
    expect(
      adminPage.items.find((entry) => entry.subject === `group:${group.id}`)
        ?.details,
    ).toEqual({ memberCount: 1 });
    expect(
      adminPage.items.find((entry) => entry.subject === `client:${client.id}`)
        ?.details,
    ).toEqual({ clientKind: "display", code: client.code });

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
      directory.list(admin, ["client"], { ...params, q: client.code }).items,
    ).toContainEqual(
      expect.objectContaining({ subject: `client:${client.id}` }),
    );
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
      },
    ]);
    expect(
      directory.resolve(owner, [
        "user:disabled",
        "anonymous",
        "user:missing",
        "client:missing",
      ]),
    ).toEqual([
      { subject: "user:disabled", kind: "user", name: "Former Member" },
      {
        subject: "anonymous",
        kind: "anonymous",
        name: "Everyone (public)",
      },
      { subject: "user:missing", kind: "user", name: "Unknown" },
      { subject: "client:missing", kind: "client", name: "Unknown" },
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
});
