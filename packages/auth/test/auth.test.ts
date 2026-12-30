import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bearerToken,
  deviceSubject,
  groupSubject,
  userSubject,
  type AuthPolicy,
  type Principal,
} from "../src/index.js";
import {
  DEVICE_COOKIE_NAME,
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
    patAllowed: () => true,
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
    user: {
      id,
      name: id,
      identities: [],
      groups,
      elevatedUntil: "2099-01-01T00:00:00.000Z",
    },
  };
}

describe("@musicociel/auth generic engine", () => {
  it("parses bearer tokens linearly while rejecting malformed schemes", () => {
    expect(bearerToken(undefined)).toBeUndefined();
    expect(bearerToken("Bearer token")).toBe("token");
    expect(bearerToken(" bearer\t  token  ")).toBe("token");
    expect(bearerToken("Bearer")).toBeUndefined();
    expect(bearerToken("Bearerx token")).toBeUndefined();
    expect(bearerToken("Bearer token\nnext")).toBeUndefined();
    expect(bearerToken(`Bearer ${" ".repeat(10_000)}token`)).toBe("token");
  });

  it("uses deterministic ids for initial access locks", async () => {
    const createWithInitialLock = async () => {
      const auth = await createAuth({
        dataDir: await tempDir(),
        policy: makePolicy(),
        initialAccessLocks: [{ subject: "anonymous" }],
      });
      await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
      return auth.listAccessLocks(userPrincipal("alice"));
    };

    const [first, second] = await Promise.all([
      createWithInitialLock(),
      createWithInitialLock(),
    ]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]).toMatchObject({ subject: "anonymous" });
    expect(first[0]!.id).toBe(second[0]!.id);
  });

  it("requires an elevated session for authorization mutations", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const unelevated: Principal = {
      user: { id: "alice", name: "alice", identities: [], groups: [] },
    };
    let requestPrincipal = unelevated;
    const server = createServer(async (req, res) => {
      await auth.handle(req, res, requestPrincipal);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api/auth`;
    try {
      const mutation = await fetch(`${base}/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: userSubject("bob"),
          scope: "server",
          roles: ["createLibraries"],
        }),
      });
      expect(mutation.status).toBe(403);
      expect(await mutation.json()).toEqual({ error: "elevation_required" });

      const read = await fetch(`${base}/locks`);
      expect(read.status).toBe(200);

      requestPrincipal = admin;
      const elevatedMutation = await fetch(`${base}/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: userSubject("bob"),
          scope: "server",
          roles: ["createLibraries"],
        }),
      });
      expect(elevatedMutation.status).toBe(200);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("initializes wildcard user grants as ordinary rights", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      initialGrants: [
        { subject: "user", scope: "auth", roles: ["localPassword"] },
      ],
    });
    expect(auth.can(userPrincipal("bob"), "auth", "localPassword")).toBe(true);
    expect(auth.listSubjectGrants("user")).toEqual([
      { scope: "auth", roles: ["localPassword"], level: "ordinary" },
    ]);
  });

  it("reports flat scope manageability for global admins", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    const owner = userPrincipal("bob");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    await auth.grantSystem(userSubject("bob"), "library:hymns", ["owner"]);

    expect(auth.canManageScope(admin, "display:screen-1")).toBe(true);
    expect(auth.canManageScope(owner, "library:hymns")).toBe(true);
    expect(auth.canManageScope(owner, "display:screen-1")).toBe(false);
    expect(auth.canManageScope({ ...admin, patId: "pat" }, "server")).toBe(
      false,
    );
  });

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
        grants: [{ scope: "library:hymns", roles: ["viewer"], level: "admin" }],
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

  it("enforces structural pass limits while leaving other restrictions to locks", async () => {
    let clock = Date.parse("2026-01-01T10:00:00Z");
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      now: () => clock,
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    // Only structural credential limits remain hard-coded.
    await expect(
      auth.createPass(admin, {
        grants: [{ scope: "server", roles: ["admin"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_pass");
    await expect(
      auth.createPass(admin, {
        grants: [{ scope: "auth", roles: ["localPassword"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_pass");
    const ownerPass = await auth.createPass(admin, {
      grants: [{ scope: "library:hymns", roles: ["owner"] }],
    });
    const ownerRedeemed = await auth.redeemPass(ownerPass.secret, {});
    expect(ownerRedeemed.ok).toBe(true);
    if (ownerRedeemed.ok) {
      expect(
        auth.can({ passes: [ownerRedeemed.pass] }, "library:hymns", "owner"),
      ).toBe(true);
    }

    // Valid pass link: session:sun operator for 60 min
    const passLink = await auth.createPass(admin, {
      label: "Sunday slides",
      grants: [{ scope: "session:sun", roles: ["operator"] }],
      expiresInMinutes: 60,
    });
    expect(Buffer.from(passLink.secret, "base64url")).toHaveLength(48);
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

  it("enforces structural device limits while leaving other restrictions to locks", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    // Pairing with server administration or authentication methods is rejected.
    await expect(
      auth.createPairing(admin, {
        label: "Bad device",
        grants: [{ scope: "server", roles: ["admin"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_device");
    await expect(
      auth.createPairing(admin, {
        label: "Bad device",
        grants: [{ scope: "auth", roles: ["localPassword"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_device");

    // Valid device pairing + 1-use enforcement + Reconnect rotation
    const pairing = await auth.createPairing(admin, {
      label: "Stage device",
      grants: [
        { scope: "library:hymns", roles: ["editor"] },
        { scope: "displayGroup:main", roles: ["cast"] },
      ],
    });
    expect(Buffer.from(pairing.secret, "base64url")).toHaveLength(48);
    const first = await auth.redeemPairing(pairing.secret, {});
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(Buffer.from(first.token, "base64url")).toHaveLength(48);
    // 1-use pairing cannot be redeemed twice
    expect((await auth.redeemPairing(pairing.secret, {})).ok).toBe(false);

    const devicePrincipal: Principal = { device: first.device };
    const renamed = await auth.updateDeviceSelf(devicePrincipal, {
      label: "Stage device renamed",
    });
    expect(renamed?.label).toBe("Stage device renamed");
    expect(auth.can(devicePrincipal, "library:hymns", "editor")).toBe(true);
    expect(auth.can(devicePrincipal, "library:hymns", "viewer")).toBe(true);
    expect(auth.can(devicePrincipal, "library:hymns", "owner")).toBe(false);
    expect(auth.can(devicePrincipal, "displayGroup:main", "cast")).toBe(true);
    expect(auth.can(devicePrincipal, "server", "admin")).toBe(false);

    // Group with server:admin cannot accept a device; group with a device cannot be granted server:admin
    const adminGroup = await auth.createGroup(admin, "Admins");
    await auth.setSubjectGrant(admin, groupSubject(adminGroup.id), "server", [
      "admin",
    ]);
    await expect(
      auth.updateGroup(admin, adminGroup.id, {
        addMembers: [deviceSubject(first.device.id)],
      }),
    ).rejects.toThrow("group_not_allowed_for_device");

    const bandGroup = await auth.createGroup(admin, "Band");
    await auth.updateGroup(admin, bandGroup.id, {
      addMembers: [deviceSubject(first.device.id)],
    });
    await expect(
      auth.setSubjectGrant(admin, groupSubject(bandGroup.id), "server", [
        "admin",
      ]),
    ).rejects.toThrow("group_has_devices");

    // Reconnect rotates token and keeps identity & grants
    const reconnect = await auth.createPairing(admin, {
      reconnectDeviceId: first.device.id,
    });
    const rotated = await auth.redeemPairing(reconnect.secret, {});
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.device.id).toBe(first.device.id);
    expect(rotated.token).not.toBe(first.token);

    const temporaryPairing = await auth.createPairing(admin, {
      label: "Temporary device",
    });
    const temporary = await auth.redeemPairing(temporaryPairing.secret, {});
    expect(temporary.ok).toBe(true);
    if (!temporary.ok) return;
    await expect(
      auth.revokeDeviceSelf({ device: temporary.device }),
    ).resolves.toBe(true);
    expect(auth.getDevice(temporary.device.id)).toBeUndefined();
  });

  it("skips device-incompatible groups chosen before pairing redemption", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const group = await auth.createGroup(admin, "Server administrators");
    const pairing = await auth.createPairing(admin, {
      label: "Device pending pairing",
      groups: [group.id],
    });
    await auth.setSubjectGrant(admin, groupSubject(group.id), "server", [
      "admin",
    ]);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const redeemed = await auth.redeemPairing(pairing.secret, {});
      expect(redeemed.ok).toBe(true);
      if (!redeemed.ok) return;
      expect(
        auth.listGroupsAsSystem().find((listed) => listed.id === group.id)
          ?.members,
      ).not.toContain(deviceSubject(redeemed.device.id));
      expect(auth.can({ device: redeemed.device }, "server", "admin")).toBe(
        false,
      );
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
      const clientId = principal.device?.id;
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
    const principal: Principal = { device: redeemed.device };
    members.add(redeemed.device.id);
    casting.add(redeemed.device.id);
    expect(auth.can(principal, `display:${redeemed.device.id}`, "output")).toBe(
      true,
    );
    expect(auth.can(principal, "session:sun", "follower")).toBe(true);

    await auth.revokeDevice(admin, redeemed.device.id);
    expect(auth.can(principal, `display:${redeemed.device.id}`, "output")).toBe(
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
      DEVICE_COOKIE_NAME,
      rotatedClient.token,
    );
    const oldPrincipal = await auth.principalOf({
      headers: { cookie: `${DEVICE_COOKIE_NAME}=${signedToken}` },
    } as IncomingMessage);
    members.add(rotatedClient.device.id);
    casting.add(rotatedClient.device.id);
    expect(
      auth.can(oldPrincipal, `display:${rotatedClient.device.id}`, "output"),
    ).toBe(true);
    expect(auth.can(oldPrincipal, "session:sun", "follower")).toBe(true);

    const reconnectPairing = await auth.createPairing(admin, {
      reconnectDeviceId: rotatedClient.device.id,
    });
    const reconnected = await auth.redeemPairing(reconnectPairing.secret, {});
    expect(reconnected.ok).toBe(true);
    expect(
      auth.can(oldPrincipal, `display:${rotatedClient.device.id}`, "output"),
    ).toBe(false);
    expect(auth.can(oldPrincipal, "session:sun", "follower")).toBe(false);
  });

  it("returns structured details for all device/group restriction errors", async () => {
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
      addMembers: [deviceSubject(redeemed.device.id)],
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
      expect(await putGrant(deviceSubject(redeemed.device.id))).toEqual({
        status: 400,
        body: {
          error: "role_not_allowed_for_device",
          blockedRoles: [{ scope: "server", role: "admin" }],
        },
      });

      const membership = await fetch(
        `${base}/groups/${encodeURIComponent(restrictedGroup.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            addMembers: [deviceSubject(redeemed.device.id)],
          }),
        },
      );
      expect(membership.status).toBe(400);
      expect(await membership.json()).toEqual({
        error: "group_not_allowed_for_device",
        blockedRoles: [{ scope: "server", role: "admin" }],
      });

      expect(await putGrant(groupSubject(deviceGroup.id))).toEqual({
        status: 400,
        body: {
          error: "group_has_devices",
          blockedRoles: [{ scope: "server", role: "admin" }],
          devices: [{ id: redeemed.device.id, label: "Booth device" }],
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
      mkdir(join(authDir, "devices"), { recursive: true }),
      mkdir(join(authDir, "groups"), { recursive: true }),
      mkdir(join(authDir, "grants"), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(
        join(authDir, "devices", "device-1.json"),
        JSON.stringify({
          id: "device-1",
          hash: "not-a-token",
          label: "Booth device",
          created: "2025-01-01T00:00:00.000Z",
        }),
      ),
      writeFile(
        join(authDir, "groups", "group-1.json"),
        JSON.stringify({
          id: "group-1",
          name: "Operations",
          members: [deviceSubject("device-1")],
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
        device: auth.getDevice("device-1")!,
      };
      expect(auth.can(devicePrincipal, "server", "admin")).toBe(false);
      expect(auth.can(devicePrincipal, "library:hymns", "owner")).toBe(true);
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls[0]?.[0]).toContain("Operations");
      expect(warning.mock.calls[0]?.[0]).toContain("Booth device");
      expect(warning.mock.calls[0]?.[0]).toContain("server/admin");
      expect(warning.mock.calls[0]?.[0]).not.toContain("library:hymns/owner");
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
      grants: [{ scope: "library:x", roles: ["viewer"] }],
    });

    await auth.removeScope("library:x");
    await auth.grantSystem(userSubject("alice"), "library:x", ["viewer"]);

    const redeemed = await auth.redeemPairing(pairing.secret, {});
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;
    expect(auth.can({ device: redeemed.device }, "library:x", "viewer")).toBe(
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

  it("enforces Invariant 4: PATs cannot mutate auth, groups, invites, passes, or devices", async () => {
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
        grants: [{ scope: "library:hymns", roles: ["viewer"], level: "admin" }],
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
    expect(auth.allowsLocalSignupForInvite(bootstrap!.secret)).toBe(true);

    const alice = userPrincipal("alice");
    const redeemed = await auth.redeemInvite(bootstrap!.secret, alice);
    expect(redeemed.ok).toBe(true);
    expect(auth.hasAnyAdminUser()).toBe(true);
    expect(auth.can(alice, "server", "admin")).toBe(true);
    expect(await auth.ensureBootstrapInvite()).toBeUndefined();

    // Cannot demote or remove the last admin user
    await expect(
      auth.setSubjectGrant(alice, userSubject("alice"), "server", [], "admin"),
    ).rejects.toThrow("last_admin");
    await expect(
      auth.removeSubject(alice, userSubject("alice")),
    ).rejects.toThrow("last_admin");

    // Once a second admin exists, alice can be demoted
    await auth.grantSystem(userSubject("bob"), "server", ["admin"]);
    await auth.setSubjectGrant(
      alice,
      userSubject("alice"),
      "server",
      [],
      "admin",
    );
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

  it("keeps a device paired when the onDevicePaired hook fails", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      onDevicePaired: async () => {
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
      expect(auth.getDevice(redeemed.device.id)).toMatchObject({
        id: redeemed.device.id,
        label: "Unassigned device",
      });
      expect(auth.previewPairing(pairing.secret)).toMatchObject({
        ok: false,
        status: 404,
      });
      expect(warning).toHaveBeenCalledOnce();
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining("the device remains paired"),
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
        const invalidExtra = await fetch(`${base}/api/auth/devices/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ extra }),
        });
        expect(invalidExtra.status).toBe(400);
        expect(await invalidExtra.json()).toEqual({ error: "invalid_request" });
      }
      const created = await fetch(`${base}/api/auth/devices/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "Paired device",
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
        `${base}/api/auth/devices/pair/${pairing.id}`,
      ).then((response) => response.json());
      expect(pending).toMatchObject({ status: "pending" });

      const redeemed = await fetch(`${base}/api/auth/devices/pair/redeem`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Test-Actor": "device",
        },
        body: JSON.stringify({ secret: pairing.secret }),
      });
      expect(redeemed.status).toBe(200);
      const redeemedStatus = await fetch(
        `${base}/api/auth/devices/pair/${pairing.id}`,
      ).then((response) => response.json());
      expect(redeemedStatus).toMatchObject({
        status: "redeemed",
        device: { label: "Paired device" },
      });

      const expiring = (await fetch(`${base}/api/auth/devices/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Expiring device" }),
      }).then((response) => response.json())) as {
        pairing: { id: string };
      };
      vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      const expiredStatus = await fetch(
        `${base}/api/auth/devices/pair/${expiring.pairing.id}`,
      ).then((response) => response.json());
      expect(expiredStatus).toEqual({ status: "expired" });

      vi.setSystemTime(Date.parse(pairing.expires) + 60 * 60 * 1000 + 1);
      const next = await fetch(`${base}/api/auth/devices/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Recent device" }),
      });
      const { pairing: recentPairing } = (await next.json()) as {
        pairing: { id: string; secret: string };
      };
      expect(
        (await fetch(`${base}/api/auth/devices/pair/${pairing.id}`)).status,
      ).toBe(404);

      const recentRedeemed = await fetch(
        `${base}/api/auth/devices/pair/redeem`,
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
        `${base}/api/auth/devices/pair/${recentPairing.id}`,
      ).then((response) => response.json());
      expect(recentStatus).toMatchObject({ status: "redeemed" });
    } finally {
      vi.useRealTimers();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("deletes pending pairing links", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("admin");
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
    const server = createServer(async (req, res) => {
      await auth.handle(req, res, admin);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const createdDevice = await fetch(`${base}/api/auth/devices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Stage display" }),
      });
      expect(createdDevice.status).toBe(201);
      const { device } = (await createdDevice.json()) as {
        device: { id: string };
      };
      const createdPairing = await fetch(`${base}/api/auth/devices/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: device.id,
          reconnectDeviceId: device.id,
        }),
      });
      expect(createdPairing.status).toBe(201);
      const { pairing } = (await createdPairing.json()) as {
        pairing: { id: string; secret: string };
      };
      const before = (await fetch(
        `${base}/api/auth/devices/${encodeURIComponent(device.id)}`,
      ).then((response) => response.json())) as {
        pairings: Array<{ id: string; status: string }>;
      };
      expect(before.pairings).toEqual([
        expect.objectContaining({ id: pairing.id, status: "pending" }),
      ]);

      const deleted = await fetch(
        `${base}/api/auth/devices/pair/${encodeURIComponent(pairing.id)}`,
        { method: "DELETE" },
      );
      expect(deleted.status).toBe(204);
      const after = (await fetch(
        `${base}/api/auth/devices/${encodeURIComponent(device.id)}`,
      ).then((response) => response.json())) as {
        pairings: Array<{ id: string }>;
      };
      expect(after.pairings).toEqual([]);
      const preview = await fetch(`${base}/api/auth/devices/pair/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: pairing.secret }),
      });
      expect(preview.status).toBe(404);
      expect(
        (
          await fetch(
            `${base}/api/auth/devices/pair/${encodeURIComponent(pairing.id)}`,
            { method: "DELETE" },
          )
        ).status,
      ).toBe(404);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("returns uniform Page shapes for admin group, invite, and device lists", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("admin");
    await auth.grantSystem(userSubject("admin"), "server", ["admin"]);
    await auth.createGroup(admin, "Choir");
    const invite = await auth.createInvite(admin, {
      label: "Choir invite",
      grants: [{ scope: "auth", roles: ["localPassword"] }],
    });
    expect(Buffer.from(invite.secret, "base64url")).toHaveLength(48);
    await auth.createDeviceAsSystem("Legacy device");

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
        ["/devices?q=Legacy", "Legacy device"],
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
            (row.device as { label?: string } | undefined)?.label,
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

  it("evaluates wildcard user and device subjects on the correct identity channels", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });

    await auth.grantSystem("user", "library:hymns", ["viewer"]);
    await auth.grantSystem("device", "session:sun", ["follower"]);
    const { device } = await auth.createDeviceAsSystem("Stage display");

    const user = userPrincipal("alice");
    const deviceOnly: Principal = { device };
    const combined: Principal = { ...user, device };

    expect(auth.can(user, "library:hymns", "viewer")).toBe(true);
    expect(auth.can(user, "session:sun", "follower")).toBe(false);
    expect(auth.can(deviceOnly, "session:sun", "follower")).toBe(true);
    expect(auth.can(deviceOnly, "library:hymns", "viewer")).toBe(false);
    expect(auth.can(combined, "library:hymns", "viewer")).toBe(true);
    expect(auth.can(combined, "session:sun", "follower")).toBe(true);
  });

  it("signs device & pass cookies with HMAC and rejects forged cookies", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    const passLink = await auth.createPass(admin, {
      label: "Choir",
      grants: [{ scope: "library:hymns", roles: ["viewer"], level: "admin" }],
    });
    const pairing = await auth.createPairing(admin, {
      label: "Stage Display",
      grants: [{ scope: "display:main", roles: ["output"] }],
    });

    const server = createServer(async (req, res) => {
      if (await auth.handle(req, res)) return;
      const principal = await auth.principalOf(req);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          device: principal.device?.id ?? null,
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
          Cookie: `${PASS_COOKIE_NAME}=v1.Zm9yZ2Vk.bad; ${DEVICE_COOKIE_NAME}=v1.Zm9yZ2Vk.bad`,
        },
      }).then((r) => r.json());
      expect(forged).toEqual({
        device: null,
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

      // Redeem pairing -> signed device cookie works
      const pairRes = await fetch(`${base}/api/auth/devices/pair/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: pairing.secret }),
      });
      const clientCookie = pairRes.headers.get("set-cookie")!.split(";")[0]!;
      const withClient = await fetch(`${base}/me`, {
        headers: { Cookie: clientCookie },
      }).then((r) => r.json());
      expect(withClient.canOutput).toBe(true);
      expect(withClient.device).toBeTruthy();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await auth.flush();
    }
  });
  it("reports inherited effective roles separately from direct grants", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    await auth.setSubjectGrant(admin, userSubject("bob"), "library:hymns", [
      "viewer",
    ]);
    const band = await auth.createGroup(admin, "Band");
    await auth.updateGroup(admin, band.id, {
      addMembers: [userSubject("bob")],
    });
    await auth.setSubjectGrant(admin, groupSubject(band.id), "library:hymns", [
      "editor",
    ]);

    const rows = auth.listScopeGrants(admin, "library:hymns");
    expect(
      rows.find((row) => row.subject === userSubject("bob"))?.inheritedRoles,
    ).toEqual(["editor"]);
    expect(
      rows.find((row) => row.subject === groupSubject(band.id))?.inheritedRoles,
    ).toBeUndefined();
  });

  it("applies class-wide grants to concrete scopes and lists them as inherited rows", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    await auth.setSubjectGrant(admin, "anonymous", "library:", ["viewer"]);
    await auth.setSubjectGrant(
      admin,
      userSubject("bob"),
      "library:",
      ["editor"],
      "admin",
    );

    expect(auth.can({}, "library:hymns", "viewer")).toBe(true);
    expect(auth.can({}, "library:psalms", "viewer")).toBe(true);
    expect(auth.can(userPrincipal("bob"), "library:hymns", "editor")).toBe(
      true,
    );
    expect(auth.can(userPrincipal("bob"), "library:hymns", "owner")).toBe(
      false,
    );

    const lock = await auth.createAccessLock(admin, {
      subject: "anonymous",
      scope: "library:hymns",
    });
    expect(auth.can({}, "library:hymns", "viewer")).toBe(false);
    expect(auth.can({}, "library:psalms", "viewer")).toBe(true);
    expect(auth.can(userPrincipal("bob"), "library:hymns", "editor")).toBe(
      true,
    );
    await auth.deleteAccessLock(admin, lock.id);

    await auth.setSubjectGrant(admin, "anonymous", "library:hymns", ["viewer"]);
    const rows = auth.listScopeGrants(admin, "library:hymns");
    const inherited = rows.filter(
      (row) => row.subject === "anonymous" && row.scope === "library:",
    );
    const exact = rows.filter(
      (row) => row.subject === "anonymous" && row.scope === "library:hymns",
    );
    expect(inherited).toHaveLength(1);
    expect(exact).toHaveLength(1);

    const exactRestriction: Principal = {
      patId: "pat",
      patScopes: [{ scope: "library:hymns", rights: ["viewer"] }],
    };
    const classRestriction: Principal = {
      patId: "pat",
      patScopes: [{ scope: "library:", rights: ["viewer"] }],
    };
    expect(auth.can(exactRestriction, "library:psalms", "viewer")).toBe(false);
    expect(auth.can(classRestriction, "library:psalms", "viewer")).toBe(true);
  });

  it("uses consistent UUID-shaped group and device ids", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const group = await auth.createGroup(admin, "Team");
    const device = await auth.createDevice(admin, "Display");
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
    expect(group.id).toMatch(uuid);
    expect(device.id).toMatch(uuid);
  });

  it("filters ordinary grants through principal-aware access locks while admin grants remain active", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    const bob = userPrincipal("bob");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    await auth.setSubjectGrant(admin, userSubject("bob"), "library:hymns", [
      "editor",
    ]);
    expect(auth.can(bob, "library:hymns", "editor")).toBe(true);

    const lock = await auth.createAccessLock(admin, {
      scope: "library:",
      role: "viewer",
      subject: userSubject("bob"),
    });
    // Bob's ordinary editor grant is inactive because editor implies the locked viewer role.
    expect(auth.can(bob, "library:hymns", "editor")).toBe(false);

    // The same user-specific lock also applies to ordinary rights reaching Bob through a group.
    const band = await auth.createGroup(admin, "Band");
    await auth.updateGroup(admin, band.id, {
      addMembers: [userSubject("bob")],
    });
    await auth.setSubjectGrant(admin, groupSubject(band.id), "library:hymns", [
      "editor",
    ]);
    expect(auth.can(bob, "library:hymns", "editor")).toBe(false);

    // Admin-level grants are always evaluated.
    await auth.setSubjectGrant(
      admin,
      userSubject("bob"),
      "library:hymns",
      ["editor"],
      "admin",
    );
    expect(auth.can(bob, "library:hymns", "editor")).toBe(true);

    // Removing the lock reactivates the still-stored ordinary grants.
    await auth.setSubjectGrant(
      admin,
      userSubject("bob"),
      "library:hymns",
      [],
      "admin",
    );
    expect(auth.can(bob, "library:hymns", "editor")).toBe(false);
    expect(await auth.deleteAccessLock(admin, lock.id)).toBe(true);
    expect(auth.can(bob, "library:hymns", "editor")).toBe(true);
  });

  it("applies anonymous and global locks without deleting ordinary grants", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    await auth.setSubjectGrant(admin, "anonymous", "library:hymns", ["viewer"]);
    expect(auth.can({}, "library:hymns", "viewer")).toBe(true);

    const anonymousLock = await auth.createAccessLock(admin, {
      scope: "library:",
      subject: "anonymous",
    });
    expect(auth.can({}, "library:hymns", "viewer")).toBe(false);
    expect(auth.can(userPrincipal("bob"), "library:hymns", "viewer")).toBe(
      false,
    );

    await auth.setSubjectGrant(
      admin,
      "anonymous",
      "library:hymns",
      ["viewer"],
      "admin",
    );
    expect(auth.can({}, "library:hymns", "viewer")).toBe(true);

    const shutdown = await auth.createAccessLock(admin, {});
    expect(auth.can({}, "library:hymns", "viewer")).toBe(true);
    expect(auth.can(userPrincipal("bob"), "server", "admin")).toBe(false);
    expect(auth.can(admin, "server", "admin")).toBe(true);

    expect(await auth.deleteAccessLock(admin, shutdown.id)).toBe(true);
    expect(await auth.deleteAccessLock(admin, anonymousLock.id)).toBe(true);
    expect(auth.can({}, "library:hymns", "viewer")).toBe(true);
  });

  it("filters ordinary temporary passes through locks but not admin-level passes", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const ordinaryLink = await auth.createPass(admin, {
      grants: [{ scope: "session:sun", roles: ["operator"] }],
    });
    const adminLink = await auth.createPass(admin, {
      level: "admin",
      grants: [{ scope: "session:sun", roles: ["operator"] }],
    });
    const ordinaryRedeemed = await auth.redeemPass(ordinaryLink.secret, {});
    const adminRedeemed = await auth.redeemPass(adminLink.secret, {});
    expect(ordinaryRedeemed.ok && adminRedeemed.ok).toBe(true);
    if (!ordinaryRedeemed.ok || !adminRedeemed.ok) return;

    expect(
      auth.can({ passes: [ordinaryRedeemed.pass] }, "session:sun", "operator"),
    ).toBe(true);
    await auth.createAccessLock(admin, {
      scope: "session:",
      role: "follower",
    });
    expect(
      auth.can({ passes: [ordinaryRedeemed.pass] }, "session:sun", "operator"),
    ).toBe(false);
    expect(
      auth.can({ passes: [adminRedeemed.pass] }, "session:sun", "operator"),
    ).toBe(true);
  });

  it("hides directory subjects only when matching locks cover every scope role", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const owner = userPrincipal("bob");

    await auth.createAccessLock(admin, {
      scope: "library:",
      role: "editor",
    });
    expect(auth.lockedDirectorySubjects(owner, "library:hymns")).toEqual([]);

    await auth.createAccessLock(admin, {
      scope: "library:",
      role: "viewer",
    });
    expect(auth.lockedDirectorySubjects(owner, "library:hymns")).toEqual(["*"]);
  });

  it("matches pass lock subjects only to the pass channel", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const link = await auth.createPass(admin, {
      grants: [{ scope: "session:sun", roles: ["operator"] }],
    });
    const redeemed = await auth.redeemPass(link.secret, {});
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;
    await auth.setSubjectGrant(admin, userSubject("bob"), "session:sun", [
      "operator",
    ]);

    await auth.createAccessLock(admin, {
      subject: "pass",
      scope: "session:",
      role: "follower",
    });
    expect(
      auth.can({ passes: [redeemed.pass] }, "session:sun", "operator"),
    ).toBe(false);
    expect(auth.can(userPrincipal("bob"), "session:sun", "operator")).toBe(
      true,
    );

    await expect(
      auth.setSubjectGrant(admin, "pass", "session:sun", ["operator"]),
    ).rejects.toThrow("invalid_subject");
  });

  it("exposes access-lock management only to server admins", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    const server = createServer(async (req, res) => {
      const actor =
        req.headers["x-test-actor"] === "admin" ? admin : userPrincipal("bob");
      await auth.handle(req, res, actor);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const forbidden = await fetch(`${base}/api/auth/locks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: "anonymous" }),
      });
      expect(forbidden.status).toBe(403);

      const created = await fetch(`${base}/api/auth/locks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Test-Actor": "admin",
        },
        body: JSON.stringify({
          scope: "library:",
          role: "editor",
          subject: "anonymous",
        }),
      });
      expect(created.status).toBe(201);
      const { lock } = (await created.json()) as {
        lock: { id: string; scope: string; role: string; subject: string };
      };
      expect(lock).toMatchObject({
        scope: "library:",
        role: "editor",
        subject: "anonymous",
      });

      const listed = await fetch(`${base}/api/auth/locks`, {
        headers: { "X-Test-Actor": "admin" },
      });
      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({ locks: [lock] });

      const invalid = await fetch(`${base}/api/auth/locks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Test-Actor": "admin",
        },
        body: JSON.stringify({ scope: "library:", role: "not-a-role" }),
      });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ error: "invalid_role" });

      const deleted = await fetch(`${base}/api/auth/locks/${lock.id}`, {
        method: "DELETE",
        headers: { "X-Test-Actor": "admin" },
      });
      expect(deleted.status).toBe(204);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
  it("models local-password and provider-specific OIDC sign-in rights for people and anonymous signup", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      oidcProviders: ["authelia"],
    });
    const admin = userPrincipal("alice");
    const bob = userPrincipal("bob");
    const bootstrap = await auth.ensureBootstrapInvite();

    expect(bootstrap?.grants).toEqual([{ scope: "server", roles: ["admin"] }]);
    expect(auth.allowsLocalSignupForInvite(bootstrap!.secret)).toBe(true);
    expect(auth.allowsOidcSignupForInvite(bootstrap!.secret, "authelia")).toBe(
      true,
    );

    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const passwordGroup = await auth.createGroup(admin, "Password users");
    await auth.setSubjectGrant(admin, groupSubject(passwordGroup.id), "auth", [
      "localPassword",
    ]);
    const groupInvite = await auth.createInvite(admin, {
      label: "Group password invite",
      groups: [passwordGroup.id],
    });
    expect(auth.allowsLocalSignupForInvite(groupInvite.secret)).toBe(true);

    await auth.setSubjectGrant(admin, userSubject("bob"), "auth", [
      "localPassword",
    ]);
    await auth.setSubjectGrant(
      admin,
      userSubject("bob"),
      "auth:oidc:authelia",
      ["signIn"],
    );
    expect(auth.can(bob, "auth", "localPassword")).toBe(true);
    expect(auth.can(bob, "auth:oidc:authelia", "signIn")).toBe(true);
    expect(auth.can(bob, "auth:oidc:other", "signIn")).toBe(false);

    await auth.setSubjectGrant(admin, "user", "auth", ["localPassword"]);
    const wildcardInvite = await auth.createInvite(admin, {
      label: "Wildcard password invite",
      grants: [{ scope: "library:hymns", roles: ["viewer"] }],
    });
    expect(auth.allowsLocalSignupForInvite(wildcardInvite.secret)).toBe(true);
    expect(auth.can({}, "auth", "localPassword")).toBe(false);
    await auth.setSubjectGrant(admin, "anonymous", "auth", ["localPassword"]);
    await auth.setSubjectGrant(admin, "anonymous", "auth:oidc:authelia", [
      "signIn",
    ]);
    expect(auth.can({}, "auth", "localPassword")).toBe(true);
    expect(auth.can({}, "auth:oidc:authelia", "signIn")).toBe(true);
    expect(auth.can({}, "auth:oidc:other", "signIn")).toBe(false);

    const anonymousPasswordLock = await auth.createAccessLock(admin, {
      subject: "anonymous",
      scope: "auth",
      role: "localPassword",
    });
    expect(auth.can({}, "auth", "localPassword")).toBe(false);
    await auth.deleteAccessLock(admin, anonymousPasswordLock.id);
    expect(auth.can({}, "auth", "localPassword")).toBe(true);
    await expect(
      auth.createPass(admin, {
        grants: [{ scope: "auth", roles: ["localPassword"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_pass");
    await expect(
      auth.createPairing(admin, {
        grants: [{ scope: "auth", roles: ["localPassword"] }],
      }),
    ).rejects.toThrow("role_not_allowed_for_device");
  });

  it("supports unpaired device inventory, later pairing, and credential disconnect", async () => {
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);

    const created = await auth.createDevice(admin, "Stage tablet");
    expect(created).toMatchObject({ label: "Stage tablet", paired: false });
    await auth.setSubjectGrant(
      admin,
      deviceSubject(created.id),
      "library:hymns",
      ["viewer"],
    );
    const group = await auth.createGroup(admin, "Stage devices");
    await auth.updateGroup(admin, group.id, {
      addMembers: [deviceSubject(created.id)],
    });

    const pairing = await auth.createPairing(admin, {
      reconnectDeviceId: created.id,
      expiresInMinutes: 60,
    });
    const redeemed = await auth.redeemPairing(pairing.secret, {});
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;
    expect(redeemed.device).toMatchObject({ id: created.id, paired: true });
    expect(
      auth.can({ device: redeemed.device }, "library:hymns", "viewer"),
    ).toBe(true);

    expect(await auth.disconnectDevice(admin, created.id)).toBe(true);
    expect(auth.getDevice(created.id)).toMatchObject({ paired: false });
    expect(auth.listSubjectGrants(deviceSubject(created.id))).toContainEqual({
      scope: "library:hymns",
      roles: ["viewer"],
      level: "ordinary",
    });
    expect(
      auth.listGroups(admin).find((candidate) => candidate.id === group.id)
        ?.members,
    ).toContain(deviceSubject(created.id));

    const rePairing = await auth.createPairing(admin, {
      reconnectDeviceId: created.id,
    });
    const reconnected = await auth.redeemPairing(rePairing.secret, {});
    expect(reconnected.ok).toBe(true);
    if (reconnected.ok) expect(reconnected.device.paired).toBe(true);
  });

  it("edits invite expiration, use limit, grants, and groups including expired invites", async () => {
    let clock = Date.parse("2026-01-01T10:00:00Z");
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      now: () => clock,
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const group = await auth.createGroup(admin, "Choir");
    const invite = await auth.createInvite(admin, {
      label: "Choir invite",
      expiresInMinutes: 15,
      maxUses: 1,
      grants: [{ scope: "library:hymns", roles: ["viewer"] }],
    });

    clock += 16 * 60_000;
    expect(auth.previewInvite(invite.secret).ok).toBe(false);

    const updated = await auth.updateInvite(admin, invite.id, {
      expires: new Date(clock + 60_000).toISOString(),
      maxUses: 2,
      grants: [{ scope: "session:sun", roles: ["follower"] }],
      groups: [group.id],
      level: "admin",
    });
    expect(updated).toMatchObject({ uses: 0, maxUses: 2, level: "admin" });
    expect(auth.previewInvite(invite.secret).ok).toBe(true);

    const first = await auth.redeemInvite(invite.secret, userPrincipal("bob"));
    const second = await auth.redeemInvite(
      invite.secret,
      userPrincipal("carol"),
    );
    const third = await auth.redeemInvite(
      invite.secret,
      userPrincipal("david"),
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok) expect(first.groups).toEqual([group.id]);
    expect(third).toMatchObject({ ok: false, error: "invalid_invite" });

    await expect(
      auth.updateInvite(admin, invite.id, { grants: [], groups: [] }),
    ).rejects.toThrow("empty_invite");
    await expect(
      auth.updateInvite(admin, invite.id, {
        expires: new Date(clock - 1_000).toISOString(),
      }),
    ).rejects.toThrow("invalid_expiry");
  });

  it("updates temporary-pass rights and expiration for existing pass cookies", async () => {
    let clock = Date.parse("2026-01-01T10:00:00Z");
    const auth = await createAuth({
      dataDir: await tempDir(),
      policy: makePolicy(),
      now: () => clock,
    });
    const admin = userPrincipal("alice");
    await auth.grantSystem(userSubject("alice"), "server", ["admin"]);
    const pass = await auth.createPass(admin, {
      label: "Rehearsal",
      expiresInMinutes: 60,
      grants: [{ scope: "session:one", roles: ["follower"] }],
    });

    const requestWithPass = () =>
      ({
        headers: {
          cookie: `${PASS_COOKIE_NAME}=${auth.cookieSigner.signJson(PASS_COOKIE_NAME, [pass.id])}`,
        },
      }) as Parameters<typeof auth.principalOf>[0];

    let principal = await auth.principalOf(requestWithPass());
    expect(auth.can(principal, "session:one", "follower")).toBe(true);
    expect(auth.can(principal, "session:two", "operator")).toBe(false);

    await auth.createAccessLock(admin, {
      scope: "session:one",
      role: "follower",
    });
    principal = await auth.principalOf(requestWithPass());
    expect(auth.can(principal, "session:one", "follower")).toBe(false);

    await auth.updatePass(admin, pass.id, {
      level: "admin",
      grants: [{ scope: "session:two", roles: ["operator"] }],
    });
    principal = await auth.principalOf(requestWithPass());
    expect(auth.can(principal, "session:one", "follower")).toBe(false);
    expect(auth.can(principal, "session:two", "operator")).toBe(true);

    clock += 61 * 60_000;
    principal = await auth.principalOf(requestWithPass());
    expect(principal.passes).toBeUndefined();

    await auth.updatePass(admin, pass.id, {
      expires: new Date(clock + 60_000).toISOString(),
    });
    principal = await auth.principalOf(requestWithPass());
    expect(principal.passes).toHaveLength(1);
    expect(auth.can(principal, "session:two", "operator")).toBe(true);
    await expect(
      auth.updatePass(admin, pass.id, {
        expires: new Date(clock - 1_000).toISOString(),
      }),
    ).rejects.toThrow("invalid_expiry");
  });
});
