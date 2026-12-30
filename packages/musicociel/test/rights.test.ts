import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expandScopeRoles, userSubject } from "@musicociel/auth";
import { createAuth } from "@musicociel/auth/server";
import {
  createMusicocielAuthPolicy,
  DISPLAY_GROUP_ROLES,
  DISPLAY_ROLES,
  LIBRARY_ROLES,
  rolesForScope,
  scopeKind,
  SERVER_ROLES,
  SESSION_ROLES,
} from "../src/protocol/rights.js";
import {
  defaultInitialAccessLocks,
  defaultInitialGrants,
} from "../src/protocol/default-access.js";

describe("musicociel role policy & scopes", () => {
  it("classifies scopes and returns roles only for known scope kinds", () => {
    expect(scopeKind("server")).toBe("server");
    expect(scopeKind("library:songs")).toBe("library");
    expect(scopeKind("session:room")).toBe("session");
    expect(scopeKind("display:client-1")).toBe("display");
    expect(scopeKind("displayGroup:sanctuary")).toBe("displayGroup");
    expect(scopeKind("library:")).toBe("library");
    expect(scopeKind("session:")).toBe("session");
    expect(scopeKind("display:")).toBe("display");
    expect(scopeKind("displayGroup:")).toBe("displayGroup");
    expect(scopeKind("other:scope")).toBeUndefined();

    expect(rolesForScope("server")).toEqual(SERVER_ROLES);
    expect(rolesForScope("library:songs")).toEqual(LIBRARY_ROLES);
    expect(rolesForScope("session:room")).toEqual(SESSION_ROLES);
    expect(rolesForScope("display:client-1")).toEqual(DISPLAY_ROLES);
    expect(rolesForScope("displayGroup:sanctuary")).toEqual(
      DISPLAY_GROUP_ROLES,
    );
    expect(rolesForScope("library:")).toEqual(LIBRARY_ROLES);
    expect(rolesForScope("other:scope")).toEqual([]);
  });

  it("expands ordered library and session tiers cleanly", () => {
    const policy = createMusicocielAuthPolicy();
    expect(expandScopeRoles(policy, "library:songs", ["owner"])).toEqual(
      new Set(["viewer", "editor", "owner"]),
    );
    expect(expandScopeRoles(policy, "library:songs", ["editor"])).toEqual(
      new Set(["viewer", "editor"]),
    );
    expect(expandScopeRoles(policy, "library:songs", ["git_push"])).toEqual(
      new Set(["git_pull", "git_push"]),
    );
    expect(
      expandScopeRoles(policy, "library:songs", ["git_push_force"]),
    ).toEqual(new Set(["git_pull", "git_push", "git_push_force"]));
    expect(expandScopeRoles(policy, "session:room", ["host"])).toEqual(
      new Set(["follower", "operator", "host"]),
    );
    expect(expandScopeRoles(policy, "session:room", ["operator"])).toEqual(
      new Set(["follower", "operator"]),
    );
  });

  it("keeps PAT restrictions hard-coded and device restrictions structural", () => {
    const policy = createMusicocielAuthPolicy();
    expect(policy.patAllowed("library:songs", "viewer")).toBe(true);
    expect(policy.patAllowed("library:songs", "editor")).toBe(true);
    expect(policy.patAllowed("library:songs", "git_pull")).toBe(true);
    expect(policy.patAllowed("library:songs", "git_push")).toBe(true);
    expect(policy.patAllowed("library:songs", "git_push_force")).toBe(true);
    expect(policy.patAllowed("library:songs", "owner")).toBe(false);
    expect(policy.patAllowed("server", "admin")).toBe(false);
  });

  it("declares the exact first-start access blueprint", () => {
    expect(defaultInitialGrants()).toEqual([
      { subject: "user", scope: "auth", roles: ["localPassword"] },
      { subject: "user", scope: "auth:oidc:", roles: ["signIn"] },
    ]);
    expect(defaultInitialAccessLocks()).toEqual([
      { subject: "anonymous", scope: "server" },
      { subject: "anonymous", scope: "auth" },
      { subject: "anonymous", scope: "auth:oidc:" },
      { subject: "anonymous", scope: "library:", role: "viewer" },
      { subject: "anonymous", scope: "library:", role: "editor" },
      { subject: "anonymous", scope: "library:", role: "git_pull" },
      { subject: "anonymous", scope: "library:", role: "git_push" },
      { subject: "anonymous", scope: "library:", role: "git_push_force" },
      { subject: "anonymous", scope: "session:", role: "follower" },
      { subject: "anonymous", scope: "display:" },
      { subject: "anonymous", scope: "displayGroup:" },
      { scope: "library:", role: "git_pull" },
      { scope: "library:", role: "git_push" },
      { scope: "library:", role: "git_push_force" },
      { subject: "pass", scope: "server" },
      { subject: "pass", scope: "auth" },
      { subject: "pass", scope: "auth:oidc:" },
      { subject: "pass", scope: "library:", role: "editor" },
      { subject: "pass", scope: "library:", role: "git_pull" },
      { subject: "pass", scope: "library:", role: "git_push" },
      { subject: "pass", scope: "library:", role: "git_push_force" },
      { subject: "pass", scope: "session:", role: "host" },
      { subject: "pass", scope: "display:" },
      { subject: "pass", scope: "displayGroup:" },
      { subject: "device", scope: "server", role: "admin" },
      { subject: "device", scope: "server", role: "createLibraries" },
      { subject: "device", scope: "auth" },
      { subject: "device", scope: "auth:oidc:" },
      { subject: "device", scope: "library:", role: "owner" },
      { subject: "device", scope: "library:", role: "git_pull" },
      { subject: "device", scope: "library:", role: "git_push" },
      { subject: "device", scope: "library:", role: "git_push_force" },
    ]);
  });

  it("seeds the blueprint with deterministic ids in an empty auth store", async () => {
    const dirs = await Promise.all([
      mkdtemp(join(tmpdir(), "mc-default-access-")),
      mkdtemp(join(tmpdir(), "mc-default-access-")),
    ]);
    try {
      const snapshots = await Promise.all(
        dirs.map(async (dataDir) => {
          const auth = await createAuth({
            dataDir,
            policy: createMusicocielAuthPolicy(),
            initialAccessLocks: defaultInitialAccessLocks(),
            initialGrants: defaultInitialGrants(),
          });
          await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
          const actor = {
            user: {
              id: "admin",
              name: "admin",
              identities: [],
              groups: [],
            },
          };
          return {
            locks: auth.listAccessLocks(actor).map((lock) => ({
              id: lock.id,
              scope: lock.scope,
              role: lock.role,
              subject: lock.subject,
            })),
            grants: auth.listSubjectGrants("user"),
          };
        }),
      );
      expect(snapshots[0]?.locks).toHaveLength(32);
      expect(snapshots[0]?.locks).toEqual(snapshots[1]?.locks);
      expect(
        snapshots[0]?.locks.every((lock) =>
          /^initial-[a-f0-9]{24}$/u.test(lock.id),
        ),
      ).toBe(true);
      expect(
        snapshots[0]?.grants.map(({ scope, roles, level }) => ({
          scope,
          roles,
          level,
        })),
      ).toEqual([
        { scope: "auth", roles: ["localPassword"], level: "ordinary" },
        { scope: "auth:oidc:", roles: ["signIn"], level: "ordinary" },
      ]);

      const auth = await createAuth({
        dataDir: dirs[0]!,
        policy: createMusicocielAuthPolicy(),
        initialAccessLocks: defaultInitialAccessLocks(),
        initialGrants: defaultInitialGrants(),
      });
      const user = {
        user: { id: "user-1", name: "User", identities: [], groups: [] },
      };
      expect(auth.can(user, "auth", "localPassword")).toBe(true);
      expect(auth.can(user, "auth:oidc:future-provider", "signIn")).toBe(true);
    } finally {
      await Promise.all(
        dirs.map((dir) => rm(dir, { recursive: true, force: true })),
      );
    }
  });
  it("does not seed the blueprint into a non-empty auth store", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "mc-default-access-existing-"),
    );
    try {
      const existing = await createAuth({
        dataDir,
        policy: createMusicocielAuthPolicy(),
      });
      await existing.grantSystem(userSubject("admin"), "server", ["admin"]);
      await existing.flush();

      const auth = await createAuth({
        dataDir,
        policy: createMusicocielAuthPolicy(),
        initialAccessLocks: defaultInitialAccessLocks(),
        initialGrants: defaultInitialGrants(),
      });
      const actor = {
        user: { id: "admin", name: "admin", identities: [], groups: [] },
      };
      expect(auth.listAccessLocks(actor)).toEqual([]);
      expect(auth.listSubjectGrants("user")).toEqual([]);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
