import { describe, expect, it } from "vitest";
import { expandScopeRoles } from "@musicociel/auth";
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

  it("enforces Pass and Client policy predicates", () => {
    const policy = createMusicocielAuthPolicy();
    expect(policy.passAllowed("library:songs", "viewer")).toBe(true);
    expect(policy.passAllowed("library:songs", "editor")).toBe(false);
    expect(policy.passAllowed("session:room", "follower")).toBe(true);
    expect(policy.passAllowed("session:room", "operator")).toBe(true);
    expect(policy.passAllowed("session:room", "host")).toBe(false);
    expect(policy.passAllowed("server", "admin")).toBe(false);

    expect(policy.patAllowed("library:songs", "viewer")).toBe(true);
    expect(policy.patAllowed("library:songs", "editor")).toBe(true);
    expect(policy.patAllowed("library:songs", "git_pull")).toBe(true);
    expect(policy.patAllowed("library:songs", "git_push")).toBe(true);
    expect(policy.patAllowed("library:songs", "git_push_force")).toBe(true);
    expect(policy.patAllowed("library:songs", "owner")).toBe(false);
    expect(policy.patAllowed("server", "admin")).toBe(false);
    expect(policy.deviceAllowed("server", "admin")).toBe(false);
    expect(policy.deviceAllowed("server", "createLibraries")).toBe(false);
    expect(policy.deviceAllowed("server", "createSessions")).toBe(true);
    expect(policy.deviceAllowed("library:songs", "owner")).toBe(false);
    expect(policy.deviceAllowed("library:songs", "editor")).toBe(true);
    expect(policy.deviceAllowed("display:c1", "output")).toBe(true);
    expect(policy.deviceAllowed("displayGroup:g1", "cast")).toBe(true);
  });
});
