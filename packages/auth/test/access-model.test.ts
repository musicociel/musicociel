import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { createDeviceAuth, type DeviceAuth } from "../src/server.js";

const rights = {
  server: ["admin", "edit", "createSessions", "display"],
  library: ["view", "edit", "admin"],
  session: [
    "view",
    "setSong",
    "setSlide",
    "editPlan",
    "listParticipants",
    "admin",
  ],
} as const;
const scopes = ["server", "library:choir", "session:room"] as const;
const directories: string[] = [];

function expandModel(
  scope: string,
  direct: ReadonlySet<string>,
  directIn: (scope: string) => ReadonlySet<string>,
): Set<string> {
  const result = new Set(direct);
  const server = directIn("server");
  const available = scope.startsWith("library:")
    ? rights.library
    : scope.startsWith("session:")
      ? rights.session
      : rights.server;
  if (server.has("admin")) {
    for (const right of available) {
      if (scope === "server" && right === "display") continue;
      result.add(right);
    }
    return result;
  }
  if (scope.startsWith("library:")) {
    if (server.has("edit") || direct.has("admin")) result.add("edit");
    if (server.has("edit") || direct.has("admin") || direct.has("edit"))
      result.add("view");
  } else if (scope.startsWith("session:")) {
    if (direct.has("admin"))
      for (const right of rights.session) result.add(right);
    if (direct.size) result.add("view");
  } else if (direct.has("admin")) {
    result.add("edit");
    result.add("createSessions");
  }
  return result;
}

async function editGrantTo(
  auth: DeviceAuth,
  principal: Parameters<DeviceAuth["editGrant"]>[0],
  deviceId: string,
  scope: string,
  next: readonly string[],
): Promise<void> {
  const before = auth.rightsForDevice(deviceId, scope);
  await auth.editGrant(principal, deviceId, scope, {
    add: next.filter((right) => !before.has(right)),
    remove: [...before].filter((right) => !next.includes(right)),
  });
}

function mulberry32(seed: number): () => number {
  return () => {
    let value = (seed += 0x6d2b79f5);
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

async function listen(auth: DeviceAuth) {
  const server = createServer((request, response) => {
    void auth.handle(request, response).then((handled) => {
      if (!handled) response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
  };
}

afterAll(async () => {
  await Promise.all(
    directories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

it("checks access invariants after 200 seeded sequences of 30 operations", async () => {
  for (let sequence = 0; sequence < 200; sequence++) {
    const directory = await mkdtemp(join(tmpdir(), "musicociel-model-"));
    directories.push(directory);
    const auth = await createDeviceAuth({
      dataDir: directory,
      manageRightFor: (scope) => ({ scope, right: "admin" }),
      expandRights: expandModel,
    });
    const { server, baseUrl } = await listen(auth);
    try {
      const devices = await Promise.all([
        auth.createDevice("Owner"),
        auth.createDevice("Sharer"),
        auth.createDevice("Guest"),
      ]);
      const principals = await Promise.all(
        devices.map(({ token }) => auth.principalOfToken(token)),
      );
      for (const scope of scopes) {
        const rightSet =
          scope === "server"
            ? rights.server
            : scope.startsWith("library:")
              ? rights.library
              : rights.session;
        await auth.grant(devices[0]!.device.id, scope, [...rightSet]);
        if (scope !== "server")
          await auth.grant(devices[1]!.device.id, scope, ["view"]);
      }
      const random = mulberry32(0x51a7 + sequence);
      const links: Array<{
        id: string;
        secret: string;
        grants: Array<{ scope: string; rights: string[] }>;
      }> = [];
      const staleSecrets = new Set<string>();
      let staleSecretChecked = false;

      for (let operation = 0; operation < 30; operation++) {
        const principalIndex = Math.floor(random() * principals.length);
        const principal = principals[principalIndex]!;
        const scope = scopes[Math.floor(random() * scopes.length)]!;
        const available =
          scope === "server"
            ? rights.server
            : scope.startsWith("library:")
              ? rights.library
              : rights.session;
        const grantRights = [...available].filter(() => random() < 0.45);
        const link = links.length
          ? links[Math.floor(random() * links.length)]
          : undefined;
        const action = Math.floor(random() * 7);
        let staleSecretChanged = false;

        if (action === 0) {
          const grants = [
            { scope, rights: grantRights.length ? grantRights : ["view"] },
          ];
          const before = auth.effectiveRightsForDevice(
            principals[principalIndex]!.kind === "device"
              ? principals[principalIndex]!.device.id
              : "",
            scope,
          );
          try {
            const created = await auth.createLink(principal, grants);
            for (const right of grants[0]!.rights)
              expect(
                before.has(right) || auth.has(principal, scope, right),
              ).toBe(true);
            links.push({
              id: created.link.id,
              secret: created.secret,
              grants,
            });
          } catch {
            // Denied operations are expected when the random principal lacks rights.
          }
        } else if (action === 1 && link) {
          const grants = [
            { scope, rights: grantRights.length ? grantRights : ["view"] },
          ];
          const before = auth.has(principal, scope, grants[0]!.rights[0]!);
          try {
            const updated = await auth.updateLink(principal, link.id, {
              grants,
            });
            if (updated) {
              expect(
                before || auth.has(principal, scope, grants[0]!.rights[0]!),
              ).toBe(true);
              link.grants = grants;
            }
          } catch {
            // Denied operations are expected when the random principal lacks rights.
          }
        } else if (action === 2 && link) {
          try {
            await auth.rotateLink(principal, link.id).then((rotated) => {
              if (rotated) {
                staleSecrets.add(link.secret);
                link.secret = rotated.secret;
                staleSecretChanged = true;
              }
            });
          } catch {
            // Denied operations are expected when the random principal lacks rights.
          }
        } else if (action === 3 && link) {
          try {
            if (await auth.revokeLink(principal, link.id)) {
              staleSecrets.add(link.secret);
              staleSecretChanged = true;
            }
          } catch {
            // Denied operations are expected when the random principal lacks rights.
          }
        } else if (action === 4 && link) {
          await fetch(`${baseUrl}/api/auth/links/redeem`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${devices[2]!.token}`,
            },
            body: JSON.stringify({ secret: link.secret }),
          });
        } else if (action === 5) {
          const target = devices[Math.floor(random() * devices.length)]!.device;
          const before = auth.rightsForDevice(target.id, scope);
          let edited = false;
          try {
            await editGrantTo(auth, principal, target.id, scope, grantRights);
            edited = true;
          } catch {
            // Includes the expected self-lockout and rights-subset denials.
          }
          const actorId = principal.device?.id;
          if (
            edited &&
            actorId !== target.id &&
            auth.has(principal, scope, "admin")
          ) {
            const after = auth.rightsForDevice(target.id, scope);
            await auth.editGrant(principal, target.id, scope, {
              add: [...before].filter((right) => !after.has(right)),
              remove: [...after].filter((right) => !before.has(right)),
            });
            expect(auth.rightsForDevice(target.id, scope)).toEqual(before);
          }
        } else {
          const listed = await auth.listLinks(principal);
          for (const item of listed) {
            expect(
              item.grants.every((grant) =>
                auth.has(principal, grant.scope, "admin"),
              ),
            ).toBe(true);
            const canManage = item.grants.every(
              (grant) =>
                auth.has(principal, grant.scope, "admin") &&
                (auth.has(principal, "server", "admin") ||
                  grant.rights.every((right) =>
                    auth.has(principal, grant.scope, right),
                  )),
            );
            expect(item.manageable).toBe(canManage);
            expect(Boolean(item.secret)).toBe(canManage);
          }
        }

        for (const device of devices)
          for (const checkScope of scopes) {
            const direct = auth.rightsForDevice(device.device.id, checkScope);
            const expected = expandModel(checkScope, direct, (other) =>
              auth.rightsForDevice(device.device.id, other),
            );
            expect(
              auth.effectiveRightsForDevice(device.device.id, checkScope),
            ).toEqual(expected);
          }
        for (const checkScope of scopes)
          for (const right of rights[
            checkScope === "server"
              ? "server"
              : checkScope.startsWith("library:")
                ? "library"
                : "session"
          ])
            expect(auth.has({}, checkScope, right)).toBe(false);

        if (staleSecretChanged && !staleSecretChecked && staleSecrets.size) {
          const probe = await auth.createDevice("Stale secret probe");
          const response = await fetch(`${baseUrl}/api/auth/links/redeem`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${probe.token}`,
            },
            body: JSON.stringify({ secret: [...staleSecrets][0] }),
          });
          expect(response.status).toBe(401);
          staleSecretChecked = true;
        }
      }
    } finally {
      await auth.flush();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});
