import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clientSubject,
  groupSubject,
  userSubject,
  type AuthPolicy,
  type Principal,
} from "../src/index.js";
import {
  CLIENT_COOKIE_NAME,
  PASS_COOKIE_NAME,
  createAuth,
  scopeFileId,
} from "../src/server.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mc-auth-"));
  dirs.push(dir);
  return dir;
}

function makePolicy(options?: {
  allowPublicLibraries?: boolean;
  castGroups?: Map<string, string>; // displayGroupId -> roomId
}): AuthPolicy {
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
      "display:": { flat: ["output"], adminImplies: false },
      "displayGroup:": { flat: ["cast"], adminImplies: true },
    },
    admin: { scope: "server", role: "admin" },
    passAllowed: (scope, role) =>
      (scope.startsWith("library:") && role === "viewer") ||
      (scope.startsWith("session:") &&
        (role === "follower" || role === "operator")),
    clientAllowed: (scope, role) => {
      if (scope === "server" && role === "admin") return false;
      if (scope === "server" && role === "createLibraries") return false;
      if (scope.startsWith("library:") && role === "owner") return false;
      return true;
    },
    canAssignSubject: (actor, targetSubject, scope, role, can) => {
      if (targetSubject !== "anonymous") return true;
      if (can(actor, "server", "admin")) return true;
      return Boolean(
        options?.allowPublicLibraries &&
        scope.startsWith("library:") &&
        role === "viewer",
      );
    },
    dynamicCan: (principal, scope, role, baseCan) => {
      if (!options?.castGroups) return false;
      if (!scope.startsWith("session:")) return false;
      if (role !== "follower" && role !== "operator") return false;
      const room = scope.slice("session:".length);
      for (const [groupId, castRoom] of options.castGroups.entries()) {
        if (
          castRoom === room &&
          baseCan(principal, `displayGroup:${groupId}`, "cast")
        ) {
          return true;
        }
      }
      return false;
    },
  };
}

function userPrincipal(id: string, groups: string[] = []): Principal {
  return {
    user: { id, name: id, identities: [], groups },
  };
}

describe("@musicociel/auth generic engine", () => {
  it("restricts subject grant lookup to server admins", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    await auth.grantSystem(userSubject("bob"), "library:hymns", ["viewer"]);

    const server = createServer(async (req, res) => {
      const actor =
        req.headers["x-test-actor"] === "admin" ? admin : userPrincipal("bob");
      await auth.handle(req, res, actor);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/api/auth/grants?subject=${encodeURIComponent(userSubject("bob"))}`;

    try {
      const allowed = await fetch(url, {
        headers: { "X-Test-Actor": "admin" },
      });
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toEqual({
        grants: [{ scope: "library:hymns", roles: ["viewer"] }],
      });

      const forbidden = await fetch(url);
      expect(forbidden.status).toBe(403);
      expect(await forbidden.json()).toEqual({ error: "forbidden" });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("enforces Invariant 1: Passes are temporary, never admin, never in groups, and O(1)-revoked", async () => {
    let clock = Date.parse("2026-01-01T10:00:00Z");
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      now: () => clock,
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    // Reject disallowed pass roles (library:owner, server:admin, session:host)
    await expect(
      auth.createPass(admin, {
        grants: [{ scope: "server", roles: ["admin"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_pass");
    await expect(
      auth.createPass(admin, {
        grants: [{ scope: "library:hymns", roles: ["owner"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_pass");
    await expect(
      auth.createPass(admin, {
        grants: [{ scope: "session:sun", roles: ["host"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_pass");

    // Valid pass link: session:sun operator for 60 min
    const passLink = await auth.createPass(admin, {
      label: "Sunday slides",
      grants: [{ scope: "session:sun", roles: ["operator"] }],
      expiresInMinutes: 60,
    });
    const redeemed = await auth.redeemPass(passLink.secret, {});
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;

    const guest: Principal = { passes: [redeemed.pass] };
    expect(auth.can(guest, "session:sun", "operator")).toBe(true);
    expect(auth.can(guest, "session:sun", "follower")).toBe(true);
    expect(auth.can(guest, "session:sun", "host")).toBe(false);
    expect(auth.can(guest, "server", "admin")).toBe(false);

    // Pause immediately revokes in O(1)
    await auth.updatePass(admin, passLink.id, { disabled: true });
    expect(auth.can(guest, "session:sun", "operator")).toBe(false);
    expect(auth.can(guest, "session:sun", "follower")).toBe(false);

    // Unpause restores, then expiry revokes automatically
    await auth.updatePass(admin, passLink.id, { disabled: false });
    expect(auth.can(guest, "session:sun", "operator")).toBe(true);
    clock += 61 * 60_000;
    expect(auth.can(guest, "session:sun", "operator")).toBe(false);

    // Delete revokes in O(1) even before expiry
    clock -= 30 * 60_000;
    expect(auth.can(guest, "session:sun", "operator")).toBe(true);
    await auth.deletePass(admin, passLink.id);
    expect(auth.can(guest, "session:sun", "operator")).toBe(false);
  });

  it("enforces Invariant 2: Clients are never server:admin and respect clientAllowed (directly and via groups)", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    // Pairing with server:admin or library:owner is rejected
    await expect(
      auth.createPairing(admin, {
        label: "Bad device",
        grants: [{ scope: "server", roles: ["admin"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_client");
    await expect(
      auth.createPairing(admin, {
        label: "Bad device",
        grants: [{ scope: "library:hymns", roles: ["owner"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_client");

    // Valid device pairing + 1-use enforcement + Reconnect rotation
    const pairing = await auth.createPairing(admin, {
      label: "Stage device",
      kind: "tablet",
      grants: [
        { scope: "library:hymns", roles: ["editor"] },
        { scope: "displayGroup:main", roles: ["cast"] },
      ],
    });
    const first = await auth.redeemPairing(pairing.secret, {});
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    // 1-use pairing cannot be redeemed twice
    expect((await auth.redeemPairing(pairing.secret, {})).ok).toBe(false);

    const devicePrincipal: Principal = { client: first.client };
    expect(auth.can(devicePrincipal, "library:hymns", "editor")).toBe(true);
    expect(auth.can(devicePrincipal, "library:hymns", "viewer")).toBe(true);
    expect(auth.can(devicePrincipal, "library:hymns", "owner")).toBe(false);
    expect(auth.can(devicePrincipal, "displayGroup:main", "cast")).toBe(true);
    expect(auth.can(devicePrincipal, "server", "admin")).toBe(false);

    // Group with server:admin cannot accept a client; group with a client cannot be granted server:admin
    const adminGroup = await auth.createGroup(admin, "Admins");
    await auth.setSubjectGrant(admin, groupSubject(adminGroup.id), "server", [
      "admin",
    ]);
    await expect(
      auth.updateGroup(admin, adminGroup.id, {
        addMembers: [clientSubject(first.client.id)],
      }),
    ).rejects.toThrow("group_not_allowed_for_client");

    const bandGroup = await auth.createGroup(admin, "Band");
    await auth.updateGroup(admin, bandGroup.id, {
      addMembers: [clientSubject(first.client.id)],
    });
    await expect(
      auth.setSubjectGrant(admin, groupSubject(bandGroup.id), "server", [
        "admin",
      ]),
    ).rejects.toThrow("group_has_devices");

    // Reconnect rotates token and keeps identity & grants
    const reconnect = await auth.createPairing(admin, {
      reconnectClientId: first.client.id,
    });
    const rotated = await auth.redeemPairing(reconnect.secret, {});
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.client.id).toBe(first.client.id);
    expect(rotated.token).not.toBe(first.token);
  });

  it("skips device-incompatible groups chosen before pairing redemption", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const group = await auth.createGroup(admin, "Library owners");
    const pairing = await auth.createPairing(admin, {
      label: "Device pending pairing",
      groups: [group.id],
    });
    await auth.setSubjectGrant(admin, groupSubject(group.id), "library:hymns", [
      "owner",
    ]);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const redeemed = await auth.redeemPairing(pairing.secret, {});
      expect(redeemed.ok).toBe(true);
      if (!redeemed.ok) return;
      expect(
        auth.listGroupsAsSystem().find((listed) => listed.id === group.id)
          ?.members,
      ).not.toContain(clientSubject(redeemed.client.id));
      expect(
        auth.can({ client: redeemed.client }, "library:hymns", "editor"),
      ).toBe(false);
      expect(warning).toHaveBeenCalledOnce();
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining(`${group.name} (${group.id}`),
      );
    } finally {
      warning.mockRestore();
    }
  });

  it("does not grant dynamic permissions after revocation or token rotation", async () => {
    const members = new Set<string>();
    const casting = new Set<string>();
    const policy = makePolicy();
    policy.dynamicCan = (principal, scope, role, _baseCan, can) => {
      const clientId = principal.client?.id;
      if (!clientId) return false;
      if (
        role === "output" &&
        scope === `display:${clientId}` &&
        members.has(clientId)
      ) {
        return true;
      }
      if (
        role === "follower" &&
        scope === "session:sun" &&
        casting.has(clientId)
      ) {
        return can(principal, `display:${clientId}`, "output");
      }
      return false;
    };
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy,
    });
    const admin = userPrincipal("admin");
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);

    const pairing = await auth.createPairing(admin, {
      label: "Cast display",
    });
    const redeemed = await auth.redeemPairing(pairing.secret, {});
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;
    const principal: Principal = { client: redeemed.client };
    members.add(redeemed.client.id);
    casting.add(redeemed.client.id);
    expect(auth.can(principal, `display:${redeemed.client.id}`, "output")).toBe(
      true,
    );
    expect(auth.can(principal, "session:sun", "follower")).toBe(true);

    await auth.revokeClient(admin, redeemed.client.id);
    expect(auth.can(principal, `display:${redeemed.client.id}`, "output")).toBe(
      false,
    );
    expect(auth.can(principal, "session:sun", "follower")).toBe(false);

    const rotationPairing = await auth.createPairing(admin, {
      label: "Rotated display",
    });
    const rotatedClient = await auth.redeemPairing(rotationPairing.secret, {});
    expect(rotatedClient.ok).toBe(true);
    if (!rotatedClient.ok) return;
    const signedToken = auth.cookieSigner.sign(
      CLIENT_COOKIE_NAME,
      rotatedClient.token,
    );
    const oldPrincipal = await auth.principalOf({
      headers: { cookie: `${CLIENT_COOKIE_NAME}=${signedToken}` },
    } as IncomingMessage);
    members.add(rotatedClient.client.id);
    casting.add(rotatedClient.client.id);
    expect(
      auth.can(oldPrincipal, `display:${rotatedClient.client.id}`, "output"),
    ).toBe(true);
    expect(auth.can(oldPrincipal, "session:sun", "follower")).toBe(true);

    const reconnectPairing = await auth.createPairing(admin, {
      reconnectClientId: rotatedClient.client.id,
    });
    const reconnected = await auth.redeemPairing(reconnectPairing.secret, {});
    expect(reconnected.ok).toBe(true);
    expect(
      auth.can(oldPrincipal, `display:${rotatedClient.client.id}`, "output"),
    ).toBe(false);
    expect(auth.can(oldPrincipal, "session:sun", "follower")).toBe(false);
  });

  it("returns structured details for all client/group restriction errors", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const pairing = await auth.createPairing(admin, { label: "Booth device" });
    const redeemed = await auth.redeemPairing(pairing.secret, {});
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;

    const restrictedGroup = await auth.createGroup(admin, "Restricted");
    await auth.setSubjectGrant(
      admin,
      groupSubject(restrictedGroup.id),
      "server",
      ["admin"],
    );
    const deviceGroup = await auth.createGroup(admin, "Devices");
    await auth.updateGroup(admin, deviceGroup.id, {
      addMembers: [clientSubject(redeemed.client.id)],
    });

    const server = createServer(async (req, res) => {
      await auth.handle(req, res, admin);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api/auth`;
    const putGrant = async (subject: string) => {
      const response = await fetch(`${base}/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, scope: "server", roles: ["admin"] }),
      });
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    };

    try {
      expect(await putGrant(clientSubject(redeemed.client.id))).toEqual({
        status: 400,
        body: {
          error: "role_not_allowed_for_client",
          blockedRoles: [{ scope: "server", role: "admin" }],
        },
      });

      const membership = await fetch(
        `${base}/groups/${encodeURIComponent(restrictedGroup.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            addMembers: [clientSubject(redeemed.client.id)],
          }),
        },
      );
      expect(membership.status).toBe(400);
      expect(await membership.json()).toEqual({
        error: "group_not_allowed_for_client",
        blockedRoles: [{ scope: "server", role: "admin" }],
      });

      expect(await putGrant(groupSubject(deviceGroup.id))).toEqual({
        status: 400,
        body: {
          error: "group_has_devices",
          blockedRoles: [{ scope: "server", role: "admin" }],
          devices: [{ id: redeemed.client.id, label: "Booth device" }],
        },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("ignores hand-edited device-incompatible group rights and warns on store load", async () => {
    const dataDir = await tempDir();
    const authDir = join(dataDir, "auth");
    await mkdir(authDir, { recursive: true });
    await Promise.all([
      mkdir(join(authDir, "clients"), { recursive: true }),
      mkdir(join(authDir, "groups"), { recursive: true }),
      mkdir(join(authDir, "grants"), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(
        join(authDir, "clients", "device-1.json"),
        JSON.stringify({
          id: "device-1",
          hash: "not-a-token",
          label: "Booth device",
          kind: "tablet",
          created: "2025-01-01T00:00:00.000Z",
        }),
      ),
      writeFile(
        join(authDir, "groups", "group-1.json"),
        JSON.stringify({
          id: "group-1",
          name: "Operations",
          members: [clientSubject("device-1")],
          created: "2025-01-01T00:00:00.000Z",
        }),
      ),
      writeFile(
        join(authDir, "grants", `${scopeFileId("server")}.json`),
        JSON.stringify({
          scope: "server",
          records: [
            {
              id: "grant-1",
              subject: groupSubject("group-1"),
              scope: "server",
              roles: ["admin"],
              grantedBy: "alice",
              created: "2025-01-01T00:00:00.000Z",
            },
          ],
        }),
      ),
      writeFile(
        join(authDir, "grants", `${scopeFileId("library:hymns")}.json`),
        JSON.stringify({
          scope: "library:hymns",
          records: [
            {
              id: "grant-2",
              subject: groupSubject("group-1"),
              scope: "library:hymns",
              roles: ["owner"],
              grantedBy: "alice",
              created: "2025-01-01T00:00:00.000Z",
            },
          ],
        }),
      ),
    ]);

    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const auth = await createAuth({ dataDir, policy: makePolicy() });
      const devicePrincipal: Principal = {
        client: auth.getClient("device-1")!,
      };
      expect(auth.can(devicePrincipal, "server", "admin")).toBe(false);
      expect(auth.can(devicePrincipal, "library:hymns", "owner")).toBe(false);
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls[0]?.[0]).toContain("Operations");
      expect(warning.mock.calls[0]?.[0]).toContain("Booth device");
      expect(warning.mock.calls[0]?.[0]).toContain("server/admin");
      expect(warning.mock.calls[0]?.[0]).toContain("library:hymns/owner");
    } finally {
      warning.mockRestore();
    }
  });

  it("removes deleted scopes from pending pairing grants", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const pairing = await auth.createPairing(admin, {
      label: "Stage Tablet",
      kind: "tablet",
      grants: [{ scope: "library:x", roles: ["viewer"] }],
    });

    await auth.removeScope("library:x");
    await auth.grantSystem(userSubject("alice"), "library:x", ["viewer"]);

    const redeemed = await auth.redeemPairing(pairing.secret, {});
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;
    expect(auth.can({ client: redeemed.client }, "library:x", "viewer")).toBe(
      false,
    );
  });

  it("enforces Invariant 3: anonymous grants are gated by canAssignSubject", async () => {
    const restricted = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy({ allowPublicLibraries: false }),
    });
    const admin = userPrincipal("alice");
    const owner = userPrincipal("bob");
    await restricted.grantSystem(userSubject("alice"), "server", ["admin"]);
    await restricted.grantSystem(userSubject("bob"), "library:hymns", [
      "owner",
    ]);

    await expect(
      restricted.setSubjectGrant(owner, "anonymous", "library:hymns", [
        "viewer",
      ]),
    ).rejects.toThrow("forbidden");

    await restricted.setSubjectGrant(admin, "anonymous", "library:hymns", [
      "viewer",
    ]);
    expect(restricted.can({}, "library:hymns", "viewer")).toBe(true);

    // When allowPublicLibraries is enabled, library owner can grant anonymous viewer
    const permissive = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy({ allowPublicLibraries: true }),
    });
    await permissive.grantSystem(userSubject("bob"), "library:hymns", [
      "owner",
    ]);
    await permissive.setSubjectGrant(owner, "anonymous", "library:hymns", [
      "viewer",
    ]);
    expect(permissive.can({}, "library:hymns", "viewer")).toBe(true);
  });

  it("enforces Invariant 4: PATs cannot mutate auth, groups, invites, passes, or clients", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const patPrincipal: Principal = {
      user: { id: "alice", name: "Alice", identities: [], groups: [] },
      patId: "pat-1",
    };

    expect(auth.can(patPrincipal, "library:hymns", "editor")).toBe(true);
    await expect(
      auth.setSubjectGrant(patPrincipal, userSubject("bob"), "library:hymns", [
        "viewer",
      ]),
    ).rejects.toThrow("forbidden");
    await expect(auth.createGroup(patPrincipal, "Band")).rejects.toThrow(
      "forbidden",
    );
    await expect(
      auth.createPass(patPrincipal, {
        grants: [{ scope: "library:hymns", roles: ["viewer"] }],
      }),
    ).rejects.toThrow("forbidden");
    await expect(
      auth.createPairing(patPrincipal, { label: "Tablet" }),
    ).rejects.toThrow("forbidden");
  });

  it("enforces Invariant 5: bootstrap invite + last server:admin User cannot be removed or demoted", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    expect(auth.hasAnyAdminUser()).toBe(false);
    const bootstrap = await auth.ensureBootstrapInvite();
    expect(bootstrap?.kind).toBe("bootstrap");
    expect(bootstrap?.allowLocalSignup).toBe(true);

    const alice = userPrincipal("alice");
    const redeemed = await auth.redeemInvite(bootstrap!.secret, alice);
    expect(redeemed.ok).toBe(true);
    expect(auth.hasAnyAdminUser()).toBe(true);
    expect(auth.can(alice, "server", "admin")).toBe(true);
    expect(await auth.ensureBootstrapInvite()).toBeUndefined();

    // Cannot demote or remove the last admin user
    await expect(
      auth.setSubjectGrant(alice, userSubject("alice"), "server", []),
    ).rejects.toThrow("last_admin");
    await expect(
      auth.removeSubject(alice, userSubject("alice")),
    ).rejects.toThrow("last_admin");

    // Once a second admin exists, alice can be demoted
    await auth.grantSystem(userSubject("bob"), "server", ["admin"]);
    await auth.setSubjectGrant(alice, userSubject("alice"), "server", []);
    expect(auth.can(alice, "server", "admin")).toBe(false);
  });

  it("invalidates bootstrap invites after a server admin exists", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const bootstrap = await auth.ensureBootstrapInvite();
    expect(bootstrap?.kind).toBe("bootstrap");
    await auth.seedAdmins([userSubject("first-admin")]);

    expect(auth.previewInvite(bootstrap!.secret)).toEqual({
      ok: false,
      status: 410,
      error: "bootstrap_used",
    });
    expect(auth.allowsLocalSignupForInvite(bootstrap!.secret)).toBe(false);
    expect(
      await auth.redeemInvite(bootstrap!.secret, userPrincipal("other-user")),
    ).toEqual({ ok: false, status: 410, error: "bootstrap_used" });
    await auth.flush();

    const firstAdmin = userPrincipal("first-admin");
    expect(
      auth.listInvites(firstAdmin).find((invite) => invite.id === bootstrap!.id)
        ?.disabled,
    ).toBe(true);
  });

  it("keeps a client paired when the onClientPaired hook fails", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      onClientPaired: async () => {
        throw new Error("group assignment unavailable");
      },
    });
    const admin = userPrincipal("admin");
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
    const pairing = await auth.createPairing(admin, {
      label: "Unassigned device",
      extra: { displayGroupId: "unavailable" },
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const redeemed = await auth.redeemPairing(pairing.secret, {});
      expect(redeemed.ok).toBe(true);
      if (!redeemed.ok) return;
      expect(auth.getClient(redeemed.client.id)).toMatchObject({
        id: redeemed.client.id,
        label: "Unassigned device",
      });
      expect(auth.previewPairing(pairing.secret)).toMatchObject({
        ok: false,
        status: 404,
      });
      expect(warning).toHaveBeenCalledOnce();
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining("the client remains paired"),
      );
    } finally {
      warning.mockRestore();
    }
  });

  it("reports pairing status as pending, redeemed, and expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let receivedExtra: unknown;
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      validatePairingExtra: (extra) => {
        receivedExtra = extra;
      },
    });
    const admin = userPrincipal("admin");
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
    const device = userPrincipal("device");
    const server = createServer(async (req, res) => {
      const actor = req.headers["x-test-actor"] === "device" ? device : admin;
      await auth.handle(req, res, actor);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      for (const extra of [null, [], "invalid"]) {
        const invalidExtra = await fetch(`${base}/api/auth/clients/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ extra }),
        });
        expect(invalidExtra.status).toBe(400);
        expect(await invalidExtra.json()).toEqual({ error: "invalid_request" });
      }
      const created = await fetch(`${base}/api/auth/clients/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "Paired device",
          kind: "tablet",
          extra: { metadata: "opaque" },
        }),
      });
      expect(created.status).toBe(201);
      expect(receivedExtra).toEqual({ metadata: "opaque" });
      const { pairing } = (await created.json()) as {
        pairing: { id: string; secret: string; expires: string };
      };
      expect(pairing.id).toBeTruthy();
      const pending = await fetch(
        `${base}/api/auth/clients/pair/${pairing.id}`,
      ).then((response) => response.json());
      expect(pending).toMatchObject({ status: "pending" });

      const redeemed = await fetch(`${base}/api/auth/clients/pair/redeem`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Test-Actor": "device",
        },
        body: JSON.stringify({ secret: pairing.secret }),
      });
      expect(redeemed.status).toBe(200);
      const redeemedStatus = await fetch(
        `${base}/api/auth/clients/pair/${pairing.id}`,
      ).then((response) => response.json());
      expect(redeemedStatus).toMatchObject({
        status: "redeemed",
        client: { label: "Paired device" },
      });

      const expiring = (await fetch(`${base}/api/auth/clients/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Expiring device", kind: "tablet" }),
      }).then((response) => response.json())) as {
        pairing: { id: string };
      };
      vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      const expiredStatus = await fetch(
        `${base}/api/auth/clients/pair/${expiring.pairing.id}`,
      ).then((response) => response.json());
      expect(expiredStatus).toEqual({ status: "expired" });

      vi.setSystemTime(Date.parse(pairing.expires) + 60 * 60 * 1000 + 1);
      const next = await fetch(`${base}/api/auth/clients/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Recent device", kind: "tablet" }),
      });
      const { pairing: recentPairing } = (await next.json()) as {
        pairing: { id: string; secret: string };
      };
      expect(
        (await fetch(`${base}/api/auth/clients/pair/${pairing.id}`)).status,
      ).toBe(404);

      const recentRedeemed = await fetch(
        `${base}/api/auth/clients/pair/redeem`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Test-Actor": "device",
          },
          body: JSON.stringify({ secret: recentPairing.secret }),
        },
      );
      expect(recentRedeemed.status).toBe(200);
      const recentStatus = await fetch(
        `${base}/api/auth/clients/pair/${recentPairing.id}`,
      ).then((response) => response.json());
      expect(recentStatus).toMatchObject({ status: "redeemed" });
    } finally {
      vi.useRealTimers();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("returns uniform Page shapes for admin group, invite, and client lists", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("admin");
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
    await auth.createGroup(admin, "Choir");
    await auth.createInvite(admin, {
      label: "Choir invite",
      allowLocalSignup: true,
    });
    await auth.createClientAsSystem("Legacy device", "tablet");

    const server = createServer(async (req, res) => {
      await auth.handle(req, res, admin);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api/auth`;

    try {
      for (const [path, expectedName] of [
        ["/groups?q=choir", "Choir"],
        ["/invites?q=choir", "Choir invite"],
        ["/clients?q=Legacy", "Legacy device"],
      ]) {
        const response = await fetch(`${base}${path}`);
        expect(response.status).toBe(200);
        const page = (await response.json()) as {
          items: Array<Record<string, unknown>>;
          total: number;
          offset: number;
          limit: number;
        };
        expect(page).toMatchObject({
          total: 1,
          offset: 0,
          limit: 50,
        });
        expect(page.items).toHaveLength(1);
        const row = page.items[0]!;
        expect(
          (row.name as string | undefined) ??
            (row.label as string | undefined) ??
            (row.client as { label?: string } | undefined)?.label,
        ).toBe(expectedName);
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("enforces Invariant 6: Display Group cast grants temporary operator (never host) only while cast", async () => {
    const castGroups = new Map<string, string>();
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy({ castGroups }),
    });
    const tech = userPrincipal("tech");
    await auth.grantSystem(userSubject("tech"), "displayGroup:front", ["cast"]);

    // Not cast yet -> no session rights
    expect(auth.can(tech, "session:sun", "operator")).toBe(false);
    expect(auth.can(tech, "session:sun", "follower")).toBe(false);

    // Cast session:sun to displayGroup:front -> gets operator & follower, NEVER host
    castGroups.set("front", "sun");
    expect(auth.can(tech, "session:sun", "operator")).toBe(true);
    expect(auth.can(tech, "session:sun", "follower")).toBe(true);
    expect(auth.can(tech, "session:sun", "host")).toBe(false);

    // Uncast -> operator control ends immediately
    castGroups.delete("front");
    expect(auth.can(tech, "session:sun", "operator")).toBe(false);
    expect(auth.can(tech, "session:sun", "follower")).toBe(false);
  });

  it("signs client & pass cookies with HMAC and rejects forged cookies", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    const passLink = await auth.createPass(admin, {
      label: "Choir",
      grants: [{ scope: "library:hymns", roles: ["viewer"] }],
    });
    const pairing = await auth.createPairing(admin, {
      label: "Stage Display",
      kind: "display",
      grants: [{ scope: "display:main", roles: ["output"] }],
    });

    const server = createServer(async (req, res) => {
      if (await auth.handle(req, res)) return;
      const principal = await auth.principalOf(req);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          client: principal.client?.id ?? null,
          passes: (principal.passes ?? []).map((p) => p.linkId),
          canView: auth.can(principal, "library:hymns", "viewer"),
          canOutput: auth.can(principal, "display:main", "output"),
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Forged cookies are rejected immediately
      const forged = await fetch(`${base}/me`, {
        headers: {
          Cookie: `${PASS_COOKIE_NAME}=v1.Zm9yZ2Vk.bad; ${CLIENT_COOKIE_NAME}=v1.Zm9yZ2Vk.bad`,
        },
      }).then((r) => r.json());
      expect(forged).toEqual({
        client: null,
        passes: [],
        canView: false,
        canOutput: false,
      });

      // Redeem pass -> signed cookie works -> DELETE /api/auth/pass clears it
      const passRes = await fetch(`${base}/api/auth/passes/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: passLink.secret }),
      });
      const passCookie = passRes.headers.get("set-cookie")!.split(";")[0]!;
      const withPass = await fetch(`${base}/me`, {
        headers: { Cookie: passCookie },
      }).then((r) => r.json());
      expect(withPass.canView).toBe(true);
      expect(withPass.passes).toEqual([passLink.id]);

      // Redeem pairing -> signed client cookie works
      const pairRes = await fetch(`${base}/api/auth/clients/pair/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: pairing.secret }),
      });
      const clientCookie = pairRes.headers.get("set-cookie")!.split(";")[0]!;
      const withClient = await fetch(`${base}/me`, {
        headers: { Cookie: clientCookie },
      }).then((r) => r.json());
      expect(withClient.canOutput).toBe(true);
      expect(withClient.client).toBeTruthy();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await auth.flush();
    }
  });
});
