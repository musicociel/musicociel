import { createServer, request as httpRequest } from "node:http";
import { createConnection } from "node:net";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_LINK_GRANTS } from "../src/index.js";
import {
  createDeviceAuth,
  sanitizeDeviceName,
  type DeviceAuth,
} from "../src/server.js";

const directories: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];
const authInstances: DeviceAuth[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
  await Promise.all(authInstances.splice(0).map((auth) => auth.flush()));
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
  vi.restoreAllMocks();
});

async function createDataDir(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-"));
  directories.push(dataDir);
  return dataDir;
}

async function createAuth(
  dataDir: string,
  onGrantsChanged?: (deviceId: string, scope: string) => void,
  onLinksChanged?: (scope: string) => void,
) {
  const auth = await createDeviceAuth({
    dataDir,
    manageRightFor: (scope) => ({ scope, right: "admin" }),
    expandRights: (scope, direct, directIn) => {
      const result = new Set(direct);
      const server = directIn("server");
      const available = scope.startsWith("session:")
        ? [
            "view",
            "setSong",
            "setSlide",
            "editPlan",
            "listParticipants",
            "admin",
          ]
        : scope.startsWith("library:")
          ? ["view", "edit", "admin"]
          : scope === "server"
            ? ["admin", "edit", "createSessions", "display"]
            : scope.startsWith("display:")
              ? ["use"]
              : [];
      if (server.has("admin") || (scope === "server" && direct.has("admin")))
        for (const right of available) {
          if (scope === "server" && right === "display") continue;
          result.add(right);
        }
      if (scope.startsWith("session:")) {
        if (direct.has("admin"))
          for (const right of available) result.add(right);
        if (direct.has("setSong")) result.add("setSlide");
        if (direct.size) result.add("view");
      }
      if (scope.startsWith("library:")) {
        if (direct.has("admin")) result.add("edit");
        if (direct.has("edit") || direct.has("admin")) result.add("view");
        if (server.has("edit")) {
          result.add("edit");
          result.add("view");
        }
      }
      if (scope.startsWith("display:") && server.has("admin"))
        result.add("use");
      if (scope === "server" && direct.has("admin")) {
        result.add("edit");
        result.add("createSessions");
      }
      return result;
    },
    onGrantsChanged,
    onLinksChanged,
  });
  authInstances.push(auth);
  return auth;
}

async function listen(auth: Awaited<ReturnType<typeof createAuth>>) {
  const server = createServer((req, res) => {
    void auth
      .handle(req, res)
      .then((handled) => {
        if (!handled) res.writeHead(404).end();
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(500).end();
      });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected TCP listener");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
  };
}

function call(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    host?: string;
  } = {},
): Promise<Response> {
  const headers = new Headers({ Host: options.host ?? "musicociel.test" });
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  if (options.body !== undefined)
    headers.set("Content-Type", "application/json");
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      `${baseUrl}${path}`,
      {
        method: options.method ?? "GET",
        headers: Object.fromEntries(headers),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | string) =>
          chunks.push(Buffer.from(chunk)),
        );
        response.on("end", () =>
          resolve(
            new Response(
              response.statusCode === 204 ? null : Buffer.concat(chunks),
              {
                status: response.statusCode,
                headers: response.headers as HeadersInit,
              },
            ),
          ),
        );
      },
    );
    request.once("error", reject);
    if (options.body !== undefined) request.write(JSON.stringify(options.body));
    request.end();
  });
}

async function register(baseUrl: string, name = "Guest") {
  const response = await call(baseUrl, "/api/auth/device", {
    method: "POST",
    body: { name },
  });
  expect(response.status).toBe(201);
  return (await response.json()) as {
    token: string;
    device: { id: string; name: string; created: string; lastSeen: string };
  };
}

async function grantOwner(
  auth: Awaited<ReturnType<typeof createAuth>>,
  scope: string,
  rights: string[],
) {
  const owner = await auth.createDevice("Owner");
  await auth.grant(owner.device.id, scope, rights);
  return {
    ...owner,
    principal: await auth.principalOfToken(owner.token),
  };
}

function createScopedLink(
  auth: DeviceAuth,
  principal: Parameters<DeviceAuth["createLink"]>[0],
  scope: string,
  rights: string[],
  options?: Parameters<DeviceAuth["createLink"]>[2],
) {
  return auth.createLink(
    principal,
    [{ scope, rights: [...new Set(rights)] }],
    options,
  );
}

async function editGrantTo(
  auth: DeviceAuth,
  principal: Parameters<DeviceAuth["editGrant"]>[0],
  deviceId: string,
  scope: string,
  rights: string[],
) {
  const previous = auth.rightsForDevice(deviceId, scope);
  await auth.editGrant(principal, deviceId, scope, {
    add: rights.filter((right) => !previous.has(right)),
    remove: [...previous].filter((right) => !rights.includes(right)),
  });
}

describe("device authentication and scoped access", () => {
  it("rejects access links above the shared grant limit", async () => {
    const auth = await createAuth(await createDataDir());
    const grants = Array.from({ length: MAX_LINK_GRANTS + 1 }, (_, index) => ({
      scope: `session:${index}`,
      rights: ["view"],
    }));

    await expect(
      auth.createLink({ kind: "localhost" }, grants),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("creates a device and persists only the token hash", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const result = await register(baseUrl, "Tablet");

    expect(result.device.id).toMatch(/^[0-9a-f]{16}$/);
    expect(result.device.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{2}$/);
    expect(result.device.name).toBe("Tablet");
    expect(await auth.principalOfToken(result.token)).toMatchObject({
      device: { id: result.device.id },
    });
    const stored = await readFile(join(dataDir, "auth/devices.json"), "utf8");
    expect(stored).not.toContain(result.token);
    expect(JSON.parse(stored)[0]).toMatchObject({
      id: result.device.id,
      hash: createHash("sha256").update(result.token).digest("hex"),
      name: "Tablet",
      lastSeen: expect.any(String),
    });
    expect(
      (await call(baseUrl, "/api/auth/device", { token: result.token })).status,
    ).toBe(200);
  });

  it("sanitizes and trims pseudo names on creation and rename", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const created = await register(baseUrl, " Al\u001bice\u200b\r\n");
    expect(created.device.name).toBe("Alice");
    expect(sanitizeDeviceName("x".repeat(61))).toBe("x".repeat(60));

    const renamed = await call(baseUrl, "/api/auth/device", {
      method: "PATCH",
      token: created.token,
      body: { name: " \u202eChoir\u0007 " },
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ device: { name: "Choir" } });
  });

  it("fails startup instead of resetting malformed auth files", async () => {
    const dataDir = await createDataDir();
    const authDir = join(dataDir, "auth");
    const devicesPath = join(authDir, "devices.json");
    await mkdir(authDir, { recursive: true });
    await writeFile(devicesPath, "{");
    await expect(createAuth(dataDir)).rejects.toThrow(devicesPath);

    await writeFile(devicesPath, JSON.stringify([{ id: "old" }]));
    await expect(createAuth(dataDir)).rejects.toThrow(devicesPath);

    await rm(devicesPath);
    await mkdir(devicesPath);
    await expect(createAuth(dataDir)).rejects.toThrow(devicesPath);
  });

  it("filters unknown stored rights from grants and links", async () => {
    const dataDir = await createDataDir();
    const authDir = join(dataDir, "auth");
    await mkdir(authDir, { recursive: true });
    const now = new Date().toISOString();
    await writeFile(
      join(authDir, "grants.json"),
      JSON.stringify([
        {
          id: "grant",
          subject: "device:stored-device",
          scope: "session:room",
          rights: ["view", "share", "manageRights"],
          created: now,
        },
      ]),
    );
    await writeFile(
      join(authDir, "links.json"),
      JSON.stringify([
        {
          id: "link",
          label: "Stored",
          grants: [{ scope: "session:room", rights: ["view", "share"] }],
          secret: "secret",
          created: now,
          createdBy: "system",
          uses: 0,
          revoked: false,
          redeemedBy: [],
        },
      ]),
    );
    const auth = await createDeviceAuth({
      dataDir,
      manageRightFor: (scope) => ({ scope, right: "admin" }),
      isValidRight: (_scope, right) => right === "view" || right === "admin",
    });
    authInstances.push(auth);
    const admin = await grantOwner(auth, "server", ["admin"]);

    expect(auth.rightsForDevice("stored-device", "session:room")).toEqual(
      new Set(["view"]),
    );
    expect(await auth.listLinks(admin.principal)).toMatchObject([
      { grants: [{ scope: "session:room", rights: ["view"] }] },
    ]);
  });

  it("creates multi-use links, counts each device once, and enforces maxUses", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const owner = await grantOwner(auth, "session:room", [
      "view",
      "view",
      "setSong",
      "admin",
    ]);
    const create = await call(baseUrl, "/api/auth/links", {
      method: "POST",
      token: owner.token,
      body: {
        grants: [{ scope: "session:room", rights: ["view"] }],
        label: "Follow",
        maxUses: 2,
      },
    });
    expect(create.status).toBe(201);
    const link = (await create.json()) as {
      link: { id: string; uses: number };
      secret: string;
    };

    const first = await register(baseUrl, "First");
    const redeem = () =>
      call(baseUrl, "/api/auth/links/redeem", {
        method: "POST",
        token: first.token,
        body: { secret: link.secret },
      });
    expect((await redeem()).status).toBe(200);
    expect((await redeem()).status).toBe(200);
    const second = await register(baseUrl, "Second");
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: second.token,
          body: { secret: link.secret },
        })
      ).status,
    ).toBe(200);
    const third = await register(baseUrl, "Third");
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: third.token,
          body: { secret: link.secret },
        })
      ).status,
    ).toBe(401);
    const listed = await call(baseUrl, "/api/auth/links?scope=session%3Aroom", {
      token: owner.token,
    });
    expect(await listed.json()).toMatchObject([
      { id: link.link.id, uses: 2, maxUses: 2 },
    ]);
    expect(auth.rightsForDevice(first.device.id, "session:room")).toEqual(
      new Set(["view"]),
    );
  });

  it("lets a device repeat its redemption after a one-use link is full", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const owner = await grantOwner(auth, "session:room", ["admin"]);
    const link = await createScopedLink(
      auth,
      owner.principal,
      "session:room",
      ["view"],
      { maxUses: 1 },
    );
    const first = await register(baseUrl, "First");
    const second = await register(baseUrl, "Second");
    const redeem = (token: string) =>
      call(baseUrl, "/api/auth/links/redeem", {
        method: "POST",
        token,
        body: { secret: link.secret },
      });

    expect((await redeem(first.token)).status).toBe(200);
    expect((await redeem(first.token)).status).toBe(200);
    expect(
      (await auth.listLinks(owner.principal, "session:room"))[0]?.uses,
    ).toBe(1);
    expect((await redeem(second.token)).status).toBe(401);
  });

  it("rejects link redemption if its device is revoked while the body is pending", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const owner = await grantOwner(auth, "session:room", ["admin"]);
    const target = await auth.createDevice("Revoked target");
    const link = await createScopedLink(auth, owner.principal, "session:room", [
      "view",
    ]);
    const server = servers.at(-1)!;
    const requestReceived = new Promise<void>((resolve) => {
      const onRequest = (request: IncomingMessage) => {
        if (request.url !== "/api/auth/links/redeem") return;
        server.off("request", onRequest);
        resolve();
      };
      server.on("request", onRequest);
    });
    const body = JSON.stringify({ secret: link.secret });
    let pendingRequest!: ReturnType<typeof httpRequest>;
    const responsePromise = new Promise<number>((resolve, reject) => {
      pendingRequest = httpRequest(
        `${baseUrl}/api/auth/links/redeem`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${target.token}`,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
            Host: "musicociel.test",
          },
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        },
      );
      pendingRequest.once("error", reject);
      pendingRequest.flushHeaders();
    });

    await requestReceived;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await auth.revokeDevice(target.device.id);
    pendingRequest.end(body);

    expect(await responsePromise).toBe(401);
    expect(auth.rightsForDevice(target.device.id, "session:room")).toEqual(
      new Set(),
    );
    expect(await auth.listLinks(owner.principal, "session:room")).toMatchObject(
      [{ id: link.link.id, uses: 0 }],
    );
  });

  it("does not treat an orphaned admin grant as a revoked device's superuser right", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const admin = await auth.createDevice("Stale admin");
    const backup = await auth.createDevice("Backup admin");
    await auth.grant(admin.device.id, "server", ["admin"]);
    await auth.grant(backup.device.id, "server", ["admin"]);
    const stalePrincipal = await auth.principalOfToken(admin.token);
    await auth.revokeDevice(admin.device.id);
    await writeFile(
      join(dataDir, "auth/grants.json"),
      JSON.stringify([
        {
          id: "orphaned-admin",
          subject: `device:${admin.device.id}`,
          scope: "server",
          rights: ["admin"],
          created: new Date().toISOString(),
        },
      ]),
    );
    const reloaded = await createAuth(dataDir);

    expect(reloaded.has(stalePrincipal, "server", "unrelated")).toBe(false);
  });

  it("limits link listing and management to scope admins", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const scope = "session:room";
    const allRights = [
      "view",
      "setSong",
      "setSlide",
      "editPlan",
      "listParticipants",
      "admin",
      "view",
    ];
    const host = await grantOwner(auth, scope, allRights);
    const coLeader = await grantOwner(
      auth,
      scope,
      allRights.filter((right) => right !== "admin"),
    );
    const created = await createScopedLink(
      auth,
      host.principal,
      scope,
      allRights,
    );

    const serverAdmin = await grantOwner(auth, "server", ["admin"]);
    const listed = await auth.listLinks(coLeader.principal, scope);
    expect(listed).toEqual([]);
    expect(await auth.listLinks(serverAdmin.principal, scope)).toMatchObject([
      { id: created.link.id, secret: created.secret },
    ]);
    await expect(
      auth.revokeLink(coLeader.principal, created.link.id),
    ).rejects.toMatchObject({ status: 403 });
    expect(await auth.revokeLink(host.principal, created.link.id)).toBe(true);
    expect(await auth.listLinks(host.principal, scope)).toEqual([]);
    expect(await auth.listLinks(coLeader.principal, scope)).toEqual([]);
  });

  it("does not list mixed-scope links to a principal who cannot share every scope", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const session = "session:room";
    const library = "library:private";
    const serverAdmin = await grantOwner(auth, "server", ["admin"]);
    const sharer = await grantOwner(auth, session, ["view", "view"]);
    const mixed = await auth.createLink(serverAdmin.principal, [
      { scope: session, rights: ["view"] },
      { scope: library, rights: ["view"] },
    ]);

    expect(await auth.listLinks(sharer.principal, session)).toEqual([]);
    expect(await auth.listLinks(sharer.principal)).toEqual([]);
    expect(mixed.link.grants.map(({ scope }) => scope)).toEqual([
      session,
      library,
    ]);
  });

  it("allows label edits but rejects grant edits for expired links", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, [
      "view",
      "admin",
      "view",
      "setSong",
    ]);
    const expiring = await createScopedLink(
      auth,
      owner.principal,
      scope,
      ["view"],
      { expiresInMinutes: 1 },
    );

    now += 61_000;
    await expect(
      auth.updateLink(owner.principal, expiring.link.id, {
        grants: [{ scope, rights: ["view", "setSong"] }],
      }),
    ).rejects.toMatchObject({ message: "link_expired", status: 409 });

    const updated = await auth.updateLink(owner.principal, expiring.link.id, {
      label: "Updated label",
    });
    expect(updated?.label).toBe("Updated label");
    expect(updated?.grants).toEqual([{ scope, rights: ["view"] }]);
  });

  it("rejects expired and revoked links without removing granted rights", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const dataDir = await createDataDir();
    const changes: string[] = [];
    const linkChanges: string[] = [];
    const auth = await createAuth(
      dataDir,
      (device, scope) => changes.push(`${device}:${scope}`),
      (scope) => linkChanges.push(scope),
    );
    const { baseUrl } = await listen(auth);
    const owner = await grantOwner(auth, "session:room", [
      "view",
      "admin",
      "view",
      "setSong",
    ]);
    const expiring = await createScopedLink(
      auth,
      owner.principal,
      "session:room",
      ["view"],
      {
        expiresInMinutes: 1,
      },
    );
    const follower = await register(baseUrl, "Follower");
    now += 61_000;
    expect(
      await auth.rotateLink(owner.principal, expiring.link.id),
    ).toBeUndefined();
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: follower.token,
          body: { secret: expiring.secret },
        })
      ).status,
    ).toBe(401);

    const retained = await createScopedLink(
      auth,
      owner.principal,
      "session:room",
      ["view"],
    );
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: follower.token,
          body: { secret: retained.secret },
        })
      ).status,
    ).toBe(200);
    expect(await auth.revokeLink(owner.principal, retained.link.id)).toBe(true);
    expect(
      auth.rightsForDevice(follower.device.id, "session:room").has("view"),
    ).toBe(true);

    const removed = await createScopedLink(
      auth,
      owner.principal,
      "session:room",
      ["setSong"],
    );
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: follower.token,
          body: { secret: removed.secret },
        })
      ).status,
    ).toBe(200);
    const followerGrantNotifications = changes.filter((change) =>
      change.startsWith(`${follower.device.id}:`),
    ).length;
    await auth.revokeLink(owner.principal, removed.link.id);
    expect(auth.rightsForDevice(follower.device.id, "session:room")).toEqual(
      new Set(["view", "setSong"]),
    );
    expect(
      changes.filter((change) => change.startsWith(`${follower.device.id}:`)),
    ).toHaveLength(followerGrantNotifications);
    const newDevice = await register(baseUrl, "New device");
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: newDevice.token,
          body: { secret: removed.secret },
        })
      ).status,
    ).toBe(401);
    await auth.flush();
    const storedDevices = JSON.parse(
      await readFile(join(dataDir, "auth/devices.json"), "utf8"),
    ) as Array<{ id: string; lastSeen: string }>;
    expect(
      storedDevices.find(({ id }) => id === newDevice.device.id),
    ).toMatchObject({
      lastSeen: new Date(now).toISOString(),
    });
    expect(linkChanges).toEqual(Array(5).fill("session:room"));
  });

  it("rolls back redemption state when link persistence fails", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, ["admin"]);
    const follower = await register(baseUrl, "Follower");
    const link = await createScopedLink(auth, owner.principal, scope, ["view"]);
    await auth.principalOfToken(follower.token);
    await auth.flush();

    const linksPath = join(dataDir, "auth/links.json");
    await rm(linksPath);
    await mkdir(linksPath);
    const failed = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: follower.token,
      body: { secret: link.secret },
    });
    expect(failed.status).toBe(500);
    expect(await auth.listLinks(owner.principal, scope)).toMatchObject([
      { id: link.link.id, uses: 0 },
    ]);
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(new Set());

    await rm(linksPath, { recursive: true });
    const retried = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: follower.token,
      body: { secret: link.secret },
    });
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({
      grants: [{ scope, rights: ["view"] }],
    });
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(
      new Set(["view"]),
    );
    expect(await auth.listLinks(owner.principal, scope)).toMatchObject([
      { id: link.link.id, uses: 1 },
    ]);
  });

  it("persists a link use before its grant when grant persistence fails", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, ["admin"]);
    const follower = await register(baseUrl, "Follower");
    const link = await createScopedLink(auth, owner.principal, scope, ["view"]);
    const grantsPath = join(dataDir, "auth/grants.json");
    await rm(grantsPath);
    await mkdir(grantsPath);

    const failed = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: follower.token,
      body: { secret: link.secret },
    });

    expect(failed.status).toBe(500);
    const persistedLinks = JSON.parse(
      await readFile(join(dataDir, "auth/links.json"), "utf8"),
    ) as Array<{ id: string; uses: number; redeemedBy: string[] }>;
    expect(
      persistedLinks.find((item) => item.id === link.link.id),
    ).toMatchObject({
      uses: 1,
      redeemedBy: [`device:${follower.device.id}`],
    });
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(new Set());

    await rm(grantsPath, { recursive: true, force: true });
    await auth.grant(owner.device.id, scope, ["admin"]);
  });

  it("keeps an expired link listed while its grants survive link revocation", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, ["view", "admin", "view"]);
    const link = await createScopedLink(
      auth,
      owner.principal,
      scope,
      ["view"],
      {
        expiresInMinutes: 1,
      },
    );
    const follower = await register(baseUrl, "Follower");
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: follower.token,
          body: { secret: link.secret },
        })
      ).status,
    ).toBe(200);

    now += 61_000;
    await auth.grant(owner.device.id, scope, ["view"]);
    expect(await auth.listLinks(owner.principal, scope)).toMatchObject([
      { id: link.link.id, expires: link.link.expires },
    ]);
    expect(await auth.revokeLink(owner.principal, link.link.id)).toBe(true);
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(
      new Set(["view"]),
    );
    expect(await auth.listLinks(owner.principal, scope)).toEqual([]);
  });

  it("preserves already granted rights when their link is revoked", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, [
      "view",
      "admin",
      "view",
      "setSlide",
    ]);
    const viewLink = await createScopedLink(auth, owner.principal, scope, [
      "view",
    ]);
    const slideLink = await createScopedLink(auth, owner.principal, scope, [
      "view",
      "setSlide",
    ]);
    const follower = await register(baseUrl, "Follower");
    for (const link of [viewLink, slideLink]) {
      const redeemed = await call(baseUrl, "/api/auth/links/redeem", {
        method: "POST",
        token: follower.token,
        body: { secret: link.secret },
      });
      expect(redeemed.status).toBe(200);
    }

    await editGrantTo(auth, owner.principal, follower.device.id, scope, [
      "view",
      "setSlide",
    ]);
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(
      new Set(["view", "setSlide"]),
    );
    expect(await auth.revokeLink(owner.principal, slideLink.link.id)).toBe(
      true,
    );
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(
      new Set(["view", "setSlide"]),
    );
    expect(await auth.revokeLink(owner.principal, viewLink.link.id)).toBe(true);
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(
      new Set(["view", "setSlide"]),
    );
  });

  it("edits rights diffs and preserves unrelated target rights", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const scope = "session:room";
    const manager = await grantOwner(auth, scope, [
      "view",
      "setSlide",
      "admin",
    ]);
    const participant = await grantOwner(auth, scope, ["view", "setSong"]);

    await editGrantTo(auth, manager.principal, participant.device.id, scope, [
      "view",
      "setSong",
      "setSlide",
    ]);
    expect(auth.rightsForDevice(participant.device.id, scope)).toEqual(
      new Set(["view", "setSong", "setSlide"]),
    );

    await editGrantTo(auth, manager.principal, participant.device.id, scope, [
      "view",
      "setSong",
    ]);
    expect(auth.rightsForDevice(participant.device.id, scope)).toEqual(
      new Set(["view", "setSong"]),
    );
    await editGrantTo(auth, manager.principal, participant.device.id, scope, [
      "view",
    ]);
    expect(auth.rightsForDevice(participant.device.id, scope)).toEqual(
      new Set(["view"]),
    );

    const follower = await grantOwner(auth, scope, ["view"]);
    await expect(
      editGrantTo(auth, follower.principal, participant.device.id, scope, [
        "view",
        "setSong",
      ]),
    ).rejects.toMatchObject({ status: 403 });
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(
      new Set(["view"]),
    );
  });

  it("preserves direct rights that are also covered by a link", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, ["view", "admin", "view"]);
    const follower = await register(baseUrl, "Follower");
    await auth.grant(follower.device.id, scope, ["view"]);
    const link = await createScopedLink(auth, owner.principal, scope, ["view"]);
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: follower.token,
          body: { secret: link.secret },
        })
      ).status,
    ).toBe(200);

    await editGrantTo(auth, owner.principal, follower.device.id, scope, [
      "view",
    ]);
    expect(await auth.revokeLink(owner.principal, link.link.id)).toBe(true);
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(
      new Set(["view"]),
    );
  });

  it("limits link revocation to admins of every grant scope", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, [
      "view",
      "admin",
      "view",
      "setSlide",
    ]);
    const partialSharer = await grantOwner(auth, scope, ["view"]);
    const fullSharer = await grantOwner(auth, scope, ["admin"]);
    const link = await createScopedLink(auth, owner.principal, scope, [
      "view",
      "setSlide",
    ]);

    await expect(
      auth.revokeLink(partialSharer.principal, link.link.id),
    ).rejects.toMatchObject({ status: 403 });
    expect(await auth.revokeLink(fullSharer.principal, link.link.id)).toBe(
      true,
    );

    const creator = await grantOwner(auth, scope, [
      "view",
      "admin",
      "view",
      "setSlide",
    ]);
    const creatorLink = await createScopedLink(auth, creator.principal, scope, [
      "view",
      "setSlide",
    ]);
    await editGrantTo(auth, creator.principal, creator.device.id, scope, [
      "view",
      "admin",
      "view",
    ]);
    expect(await auth.revokeLink(creator.principal, creatorLink.link.id)).toBe(
      true,
    );

    const managerWithoutShare = await grantOwner(auth, scope, ["admin"]);
    const managerLink = await createScopedLink(auth, owner.principal, scope, [
      "view",
    ]);
    expect(
      await auth.revokeLink(managerWithoutShare.principal, managerLink.link.id),
    ).toBe(true);

    const serverAdmin = await grantOwner(auth, "server", ["admin"]);
    const superuserLink = await createScopedLink(auth, owner.principal, scope, [
      "view",
    ]);
    expect(
      await auth.revokeLink(serverAdmin.principal, superuserLink.link.id),
    ).toBe(true);
  });

  it("does not restore rights when a device redeems a link after its grant was removed", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, ["view", "admin", "view"]);
    const link = await createScopedLink(
      auth,
      owner.principal,
      scope,
      ["view"],
      {
        maxUses: 1,
      },
    );
    const follower = await register(baseUrl, "Follower");
    const redeem = () =>
      call(baseUrl, "/api/auth/links/redeem", {
        method: "POST",
        token: follower.token,
        body: { secret: link.secret },
      });
    expect((await redeem()).status).toBe(200);
    await editGrantTo(auth, owner.principal, follower.device.id, scope, []);

    const repeated = await redeem();
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({
      grants: [],
      alreadyRedeemed: true,
    });
    expect(auth.rightsForDevice(follower.device.id, scope)).toEqual(new Set());

    const other = await register(baseUrl, "Other");
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: other.token,
          body: { secret: link.secret },
        })
      ).status,
    ).toBe(401);
    const listed = await auth.listLinks(owner.principal, scope);
    expect(listed[0]).toMatchObject({ uses: 1, maxUses: 1 });
  });

  it("keeps multi-scope link rights for current redeemers and rotates secrets", async () => {
    const dataDir = await createDataDir();
    const changedScopes: string[] = [];
    const auth = await createAuth(dataDir, undefined, (scope) =>
      changedScopes.push(scope),
    );
    const { baseUrl } = await listen(auth);
    const library = "library:choir";
    const session = "session:room";
    const ownerDevice = await auth.createDevice("Owner");
    await auth.grant(ownerDevice.device.id, library, [
      "view",
      "admin",
      "view",
      "edit",
    ]);
    await auth.grant(ownerDevice.device.id, session, [
      "view",
      "admin",
      "view",
      "setSlide",
    ]);
    const owner = await auth.principalOfToken(ownerDevice.token);
    const link = await auth.createLink(owner, [
      { scope: library, rights: ["view"] },
      { scope: session, rights: ["view"] },
    ]);
    const redeem = (token: string, secret: string) =>
      call(baseUrl, "/api/auth/links/redeem", {
        method: "POST",
        token,
        body: { secret },
      });

    const first = await auth.createDevice("First");
    expect((await redeem(first.token, link.secret)).status).toBe(200);
    await auth.updateLink(owner, link.link.id, {
      label: "Updated",
      grants: [
        { scope: library, rights: ["edit"] },
        { scope: session, rights: ["view", "setSlide"] },
      ],
    });
    expect(auth.rightsForDevice(first.device.id, library)).toEqual(
      new Set(["view"]),
    );
    expect(auth.rightsForDevice(first.device.id, session)).toEqual(
      new Set(["view"]),
    );

    const second = await auth.createDevice("Second");
    expect((await redeem(second.token, link.secret)).status).toBe(200);
    expect(auth.rightsForDevice(second.device.id, library)).toEqual(
      new Set(["edit"]),
    );
    expect(auth.rightsForDevice(second.device.id, session)).toEqual(
      new Set(["view", "setSlide"]),
    );
    await auth.updateLink(owner, link.link.id, {
      grants: [{ scope: library, rights: ["edit"] }],
    });
    const renewed = await redeem(first.token, link.secret);
    expect(renewed.status).toBe(200);
    expect(await renewed.json()).toMatchObject({
      grants: [
        { scope: library, rights: ["view"] },
        { scope: session, rights: ["view"] },
      ],
      alreadyRedeemed: true,
    });
    await editGrantTo(auth, owner, first.device.id, library, ["view", "edit"]);
    const reordered = await redeem(first.token, link.secret);
    expect(
      ((await reordered.json()) as { grants: { scope: string }[] }).grants.map(
        ({ scope }) => scope,
      ),
    ).toEqual([library, session]);
    const updated = await auth.updateLink(owner, link.link.id, {
      grants: [
        { scope: library, rights: ["edit"] },
        { scope: session, rights: ["view", "setSlide"] },
      ],
    });
    expect(updated).not.toHaveProperty("redeemedBy");
    const partial = await grantOwner(auth, library, ["view"]);
    expect(await auth.listLinks(partial.principal)).toEqual([]);

    const rotated = await auth.rotateLink(owner, link.link.id);
    expect(rotated?.link).not.toHaveProperty("redeemedBy");
    const oldSecretDevice = await auth.createDevice("Old secret");
    expect((await redeem(oldSecretDevice.token, link.secret)).status).toBe(401);
    const third = await auth.createDevice("Third");
    expect((await redeem(third.token, rotated!.secret)).status).toBe(200);
    await auth.revokeLink(owner, link.link.id);
    const fourth = await auth.createDevice("Fourth");
    expect((await redeem(fourth.token, rotated!.secret)).status).toBe(401);
    expect(auth.rightsForDevice(third.device.id, library)).toEqual(
      new Set(["edit"]),
    );
    expect(auth.rightsForDevice(third.device.id, session)).toEqual(
      new Set(["view", "setSlide"]),
    );
    expect(changedScopes).toEqual(expect.arrayContaining([library, session]));
  });

  it("enforces link and grant rights subsets and prevents self-lockout", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const owner = await grantOwner(auth, "session:room", [
      "view",
      "view",
      "admin",
    ]);
    const viewer = await grantOwner(auth, "session:room", ["view"]);
    const invalidLink = await call(baseUrl, "/api/auth/links", {
      method: "POST",
      token: viewer.token,
      body: {
        grants: [{ scope: "session:room", rights: ["view", "setSlide"] }],
      },
    });
    expect(invalidLink.status).toBe(403);
    const invalidEdit = await call(
      baseUrl,
      `/api/auth/devices/${owner.device.id}/grants`,
      {
        method: "PATCH",
        token: viewer.token,
        body: {
          scope: "session:room",
          add: ["setSlide"],
          remove: [],
        },
      },
    );
    expect(invalidEdit.status).toBe(403);
    const selfLockout = await call(
      baseUrl,
      `/api/auth/devices/${owner.device.id}/grants`,
      {
        method: "PATCH",
        token: owner.token,
        body: {
          scope: "session:room",
          add: [],
          remove: ["admin"],
        },
      },
    );
    expect(selfLockout.status).toBe(409);
    expect(auth.has(owner.principal, "session:room", "admin")).toBe(true);
  });

  it("does not grant implicit localhost rights and supports server-admin superusers", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const localRequest = {
      url: "/",
      method: "GET",
      headers: { host: "127.0.0.1" },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as IncomingMessage;
    const local = await auth.principalOf(localRequest);
    expect(local).toEqual({});
    expect(auth.has(local, "session:any", "whatever")).toBe(false);
    expect(auth.has(local, "server", "admin")).toBe(false);

    const admin = await register(baseUrl, "Admin");
    await auth.grant(admin.device.id, "server", ["admin"]);
    const principal = await auth.principalOfToken(admin.token);
    expect(auth.has(principal, "session:any", "whatever")).toBe(true);
    expect(auth.has(principal, "server", "display")).toBe(false);
    expect(
      (await call(baseUrl, "/api/auth/devices", { token: admin.token })).status,
    ).toBe(200);
  });

  it("limits visible device grants to administered scopes", async () => {
    const auth = await createAuth(await createDataDir());
    const manager = await grantOwner(auth, "session:room", ["admin"]);
    const visible = await auth.createDevice("Session participant");
    const unrelated = await auth.createDevice("Library-only device");
    const participant = await auth.createDevice("Unmatched participant");
    await auth.grant(visible.device.id, "session:room", ["view"]);
    await auth.grant(visible.device.id, "library:private", ["edit"]);
    await auth.grant(unrelated.device.id, "library:private", ["view"]);

    const listing = auth.listVisibleDevices(manager.principal, [
      participant.device.id,
    ]);
    expect(listing.scopes).toEqual(["session:room"]);
    expect(listing.devices.map(({ device }) => device.id)).toEqual(
      expect.arrayContaining([
        manager.device.id,
        visible.device.id,
        participant.device.id,
      ]),
    );
    expect(listing.devices.map(({ device }) => device.id)).not.toContain(
      unrelated.device.id,
    );
    expect(
      listing.devices.find(({ device }) => device.id === visible.device.id)
        ?.grants,
    ).toMatchObject([{ scope: "session:room", rights: ["view"] }]);
    expect(
      listing.devices.find(({ device }) => device.id === participant.device.id)
        ?.grants,
    ).toMatchObject([{ scope: "session:room", rights: [] }]);
  });

  it("attributes link grants to their creator and protects that admin", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const scope = "session:room";
    const owner = await grantOwner(auth, scope, ["admin"]);
    const otherAdmin = await auth.createDevice("Other admin");
    const link = await auth.createLink(owner.principal, [
      { scope, rights: ["admin"] },
    ]);
    const { baseUrl } = await listen(auth);
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: otherAdmin.token,
          body: { secret: link.secret },
        })
      ).status,
    ).toBe(200);

    const principal = await auth.principalOfToken(otherAdmin.token);
    await expect(
      auth.editGrant(principal, owner.device.id, scope, {
        remove: ["admin"],
      }),
    ).rejects.toMatchObject({ status: 403 });
    await auth.flush();
    const records = JSON.parse(
      await readFile(join(dataDir, "auth", "grants.json"), "utf8"),
    ) as Array<{
      subject: string;
      scope: string;
      grantedBy: string;
      link?: string;
    }>;
    expect(records).toContainEqual(
      expect.objectContaining({
        subject: `device:${otherAdmin.device.id}`,
        scope,
        grantedBy: owner.device.id,
        link: link.link.id,
      }),
    );
  });

  it("protects the administrator who most recently changed a link grant", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const scope = "session:room";
    const creator = await grantOwner(auth, scope, ["admin"]);
    const editor = await grantOwner(auth, scope, ["admin"]);
    const unprotected = await auth.createDevice("Unprotected admin");
    await auth.grant(unprotected.device.id, scope, ["admin"]);

    const link = await auth.createLink(creator.principal, [
      { scope, rights: ["view"] },
    ]);
    expect(link.link.grants[0]).not.toHaveProperty("grantedBy");
    await auth.flush();
    const createdLinks = JSON.parse(
      await readFile(join(dataDir, "auth", "links.json"), "utf8"),
    ) as Array<{
      id: string;
      grants: Array<{ scope: string; rights: string[]; grantedBy?: string }>;
    }>;
    expect(createdLinks.find(({ id }) => id === link.link.id)?.grants).toEqual([
      { scope, rights: ["view"], grantedBy: creator.device.id },
    ]);
    await auth.updateLink(editor.principal, link.link.id, {
      grants: [{ scope, rights: ["admin"] }],
    });
    await auth.updateLink(editor.principal, link.link.id, {
      label: "Rights updated",
    });
    const rotated = await auth.rotateLink(editor.principal, link.link.id);
    expect(rotated?.link.grants[0]).not.toHaveProperty("grantedBy");

    const duplicate = await auth.createLink(editor.principal, [
      { scope, rights: ["admin"] },
    ]);
    await auth.flush();
    const storedLinks = JSON.parse(
      await readFile(join(dataDir, "auth", "links.json"), "utf8"),
    ) as Array<{
      id: string;
      grants: Array<{
        scope: string;
        rights: string[];
        grantedBy?: string;
      }>;
    }>;
    expect(storedLinks.find(({ id }) => id === link.link.id)?.grants).toEqual([
      { scope, rights: ["admin"], grantedBy: editor.device.id },
    ]);
    expect(
      storedLinks.find(({ id }) => id === duplicate.link.id)?.grants,
    ).toEqual([{ scope, rights: ["admin"], grantedBy: editor.device.id }]);
    const listed = await auth.listLinks(editor.principal, scope);
    expect(listed.find(({ id }) => id === link.link.id)?.grants).toEqual([
      { scope, rights: ["admin"] },
    ]);

    const redeemer = await auth.createDevice("Redeemer");
    const { baseUrl } = await listen(auth);
    const listedResponse = await call(
      baseUrl,
      `/api/auth/links?scope=${encodeURIComponent(scope)}`,
      { token: editor.token },
    );
    const listedResponseLinks = (await listedResponse.json()) as Array<{
      grants: Array<Record<string, unknown>>;
    }>;
    expect(listedResponseLinks[0]?.grants[0]).not.toHaveProperty("grantedBy");
    const directGrant = await auth.createDevice("Direct grant");
    await auth.grant(directGrant.device.id, scope, ["admin"], {
      link: link.link.id,
    });
    expect(
      (
        await call(baseUrl, "/api/auth/links/redeem", {
          method: "POST",
          token: redeemer.token,
          body: { secret: rotated!.secret },
        })
      ).status,
    ).toBe(200);
    await auth.flush();
    const storedGrants = JSON.parse(
      await readFile(join(dataDir, "auth", "grants.json"), "utf8"),
    ) as Array<{
      subject: string;
      scope: string;
      grantedBy: string;
      link?: string;
    }>;
    expect(
      storedGrants.find(
        ({ subject }) => subject === `device:${directGrant.device.id}`,
      ),
    ).toMatchObject({ grantedBy: editor.device.id, link: link.link.id });
    expect(
      storedGrants.find(
        ({ subject }) => subject === `device:${redeemer.device.id}`,
      ),
    ).toMatchObject({ grantedBy: editor.device.id, link: link.link.id });
    const principal = await auth.principalOfToken(redeemer.token);
    await expect(
      auth.editGrant(principal, editor.device.id, scope, {
        remove: ["admin"],
      }),
    ).rejects.toMatchObject({ status: 403 });
    await auth.editGrant(principal, unprotected.device.id, scope, {
      remove: ["admin"],
    });
    expect(
      auth.rightsForDevice(unprotected.device.id, scope).has("admin"),
    ).toBe(false);
  });

  it("revoking a device removes all of its grants", async () => {
    const dataDir = await createDataDir();
    const changes: string[] = [];
    const auth = await createAuth(dataDir, (id, scope) =>
      changes.push(`${id}:${scope}`),
    );
    const { baseUrl } = await listen(auth);
    const admin = await register(baseUrl, "Admin");
    await auth.grant(admin.device.id, "server", ["admin"]);
    const granted = await register(baseUrl, "Granted");
    await auth.grant(granted.device.id, "session:room", ["view"]);
    const owner = await grantOwner(auth, "session:room", ["admin"]);
    const link = await createScopedLink(auth, owner.principal, "session:room", [
      "view",
    ]);
    const redeemed = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: granted.token,
      body: { secret: link.secret },
    });
    expect(redeemed.status).toBe(200);
    expect(
      (
        await call(baseUrl, `/api/auth/devices/${granted.device.id}`, {
          method: "DELETE",
          token: admin.token,
        })
      ).status,
    ).toBe(204);
    expect(auth.rightsForDevice(granted.device.id, "session:room").size).toBe(
      0,
    );
    await auth.flush();
    const savedLinks = JSON.parse(
      await readFile(join(dataDir, "auth/links.json"), "utf8"),
    ) as Array<{ id: string; redeemedBy: string[] }>;
    expect(
      savedLinks.find(({ id }) => id === link.link.id)?.redeemedBy,
    ).toEqual([]);
    expect(await auth.principalOfToken(granted.token)).toEqual({});
    expect(changes).toContain(`device:${granted.device.id}:session:room`);
  });

  it("applies device-creation and failed-link rate limits per IP", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const statuses: number[] = [];
    for (let index = 0; index < 11; index++)
      statuses.push(
        (
          await call(baseUrl, "/api/auth/device", {
            method: "POST",
            body: { name: `Device ${index}` },
          })
        ).status,
      );
    expect(statuses).toEqual([...Array(10).fill(201), 429]);

    const { token } = await auth.createDevice("Test");
    const failures: number[] = [];
    for (let index = 0; index < 6; index++)
      failures.push(
        (
          await call(baseUrl, "/api/auth/links/redeem", {
            method: "POST",
            token,
            body: { secret: "invalid" },
          })
        ).status,
      );
    expect(failures).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("blocks a valid redemption after five failed secrets", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const owner = await grantOwner(auth, "session:room", ["admin"]);
    const link = await createScopedLink(auth, owner.principal, "session:room", [
      "view",
    ]);
    const follower = await auth.createDevice("Follower");

    for (let index = 0; index < 5; index++) {
      const response = await call(baseUrl, "/api/auth/links/redeem", {
        method: "POST",
        token: follower.token,
        body: { secret: `invalid-${index}` },
      });
      expect(response.status).toBe(401);
    }

    const blocked = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: follower.token,
      body: { secret: link.secret },
    });
    expect(blocked.status).toBe(429);
    expect(auth.rightsForDevice(follower.device.id, "session:room")).toEqual(
      new Set(),
    );
    expect(
      (await auth.listLinks(owner.principal, "session:room"))[0]?.uses,
    ).toBe(0);
  });

  it("enforces the body cap and ignores an aborted request", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl, port } = await listen(auth);
    const large = await fetch(`${baseUrl}/api/auth/device`, {
      method: "POST",
      headers: { Host: "musicociel.test", "Content-Type": "application/json" },
      body: JSON.stringify({ name: "x".repeat(2048) }),
    });
    expect(large.status).toBe(413);

    const socket = createConnection({ host: "127.0.0.1", port });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    socket.write(
      `POST /api/auth/device HTTP/1.1\r\nHost: musicociel.test\r\nContent-Length: 200\r\n\r\n{"name":`,
    );
    socket.destroy();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(auth.listDevices()).toEqual([]);
  });

  it("supports groups for devices and users, including group-only links", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const admin = await register(baseUrl, "Admin");
    await auth.grant(admin.device.id, "server", ["admin"]);
    const guest = await register(baseUrl, "Singer");

    const createdGroup = await call(baseUrl, "/api/auth/groups", {
      method: "POST",
      token: admin.token,
      body: { name: "Choir" },
    });
    expect(createdGroup.status).toBe(201);
    const group = (await createdGroup.json()) as {
      id: string;
      name: string;
    };

    const granted = await call(
      baseUrl,
      `/api/auth/groups/${encodeURIComponent(group.id)}/grants`,
      {
        method: "PATCH",
        token: admin.token,
        body: { scope: "library:hymns", add: ["view"] },
      },
    );
    expect(granted.status).toBe(204);

    const groupLink = await call(baseUrl, "/api/auth/links", {
      method: "POST",
      token: admin.token,
      body: {
        label: "Join choir",
        grants: [],
        groups: [group.id],
      },
    });
    expect(groupLink.status).toBe(201);
    const { secret } = (await groupLink.json()) as { secret: string };

    expect(
      auth.has(
        await auth.principalOfToken(guest.token),
        "library:hymns",
        "view",
      ),
    ).toBe(false);

    const redeemed = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: guest.token,
      body: { secret },
    });
    expect(redeemed.status).toBe(200);
    expect(
      auth.has(
        await auth.principalOfToken(guest.token),
        "library:hymns",
        "view",
      ),
    ).toBe(true);

    expect(
      auth.has(
        { user: { id: "alice", name: "Alice", groups: [group.id] } },
        "library:hymns",
        "view",
      ),
    ).toBe(true);

    const deleted = await call(
      baseUrl,
      `/api/auth/groups/${encodeURIComponent(group.id)}`,
      { method: "DELETE", token: admin.token },
    );
    expect(deleted.status).toBe(204);
    expect(
      auth.has(
        await auth.principalOfToken(guest.token),
        "library:hymns",
        "view",
      ),
    ).toBe(false);
  });

  it("supports link targets (any, device, user) and temporarily disabling links", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const admin = await register(baseUrl, "Admin");
    await auth.grant(admin.device.id, "server", ["admin"]);
    const guest = await register(baseUrl, "Guest");

    const userOnly = await call(baseUrl, "/api/auth/links", {
      method: "POST",
      token: admin.token,
      body: {
        label: "User invite",
        grants: [{ scope: "library:choir", rights: ["view"] }],
        target: "user",
      },
    });
    expect(userOnly.status).toBe(201);
    const userLink = (await userOnly.json()) as {
      link: { id: string; target: string };
      secret: string;
    };
    expect(userLink.link.target).toBe("user");
    const rejected = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: guest.token,
      body: { secret: userLink.secret },
    });
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toMatchObject({ error: "sign_in_required" });

    const displayLinkRes = await call(baseUrl, "/api/auth/links", {
      method: "POST",
      token: admin.token,
      body: {
        label: "Projector",
        grants: [{ scope: "server", rights: ["display"] }],
        target: "user",
      },
    });
    expect(displayLinkRes.status).toBe(201);
    const displayLink = (await displayLinkRes.json()) as {
      link: { id: string; target: string; disabled: boolean };
      secret: string;
    };
    expect(displayLink.link.target).toBe("device");

    const disabled = await call(
      baseUrl,
      `/api/auth/links/${encodeURIComponent(displayLink.link.id)}`,
      {
        method: "PATCH",
        token: admin.token,
        body: { disabled: true },
      },
    );
    expect(disabled.status).toBe(200);
    const blocked = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: guest.token,
      body: { secret: displayLink.secret },
    });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ error: "link_disabled" });

    const enabled = await call(
      baseUrl,
      `/api/auth/links/${encodeURIComponent(displayLink.link.id)}`,
      {
        method: "PATCH",
        token: admin.token,
        body: { disabled: false },
      },
    );
    expect(enabled.status).toBe(200);
    const ok = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: guest.token,
      body: { secret: displayLink.secret },
    });
    expect(ok.status).toBe(200);
    expect(
      auth.has(await auth.principalOfToken(guest.token), "server", "display"),
    ).toBe(true);
  });

  it("supports HttpOnly device cookies, trusted admin labels, reconnect links, and last-admin protection", async () => {
    const dataDir = await createDataDir();
    const auth = await createAuth(dataDir);
    const { baseUrl } = await listen(auth);
    const admin = await register(baseUrl, "Admin");
    await auth.grant(admin.device.id, "server", ["admin"]);

    const revokeLast = await call(
      baseUrl,
      `/api/auth/devices/${encodeURIComponent(admin.device.id)}`,
      { method: "DELETE", token: admin.token },
    );
    expect(revokeLast.status).toBe(409);

    const createdRes = await fetch(`${baseUrl}/api/auth/device`, {
      method: "POST",
      headers: {
        Host: "musicociel.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Spoofed Name" }),
    });
    expect(createdRes.status).toBe(201);
    const setCookie = createdRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("musicociel_device=");
    expect(setCookie).toContain("HttpOnly");
    const cookiePair = setCookie.split(";")[0]!;
    const created = (await createdRes.json()) as {
      token: string;
      device: { id: string; code: string; name: string; label?: string };
    };
    expect(created.device.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{2}$/);

    const viaCookie = await fetch(`${baseUrl}/api/auth/device`, {
      headers: { Host: "musicociel.test", Cookie: cookiePair },
    });
    expect(viaCookie.status).toBe(200);

    const labeled = await call(
      baseUrl,
      `/api/auth/devices/${encodeURIComponent(created.device.id)}`,
      {
        method: "PATCH",
        token: admin.token,
        body: { label: "Main Projector" },
      },
    );
    expect(labeled.status).toBe(200);
    expect(await labeled.json()).toMatchObject({
      device: { id: created.device.id, label: "Main Projector" },
    });
    await call(baseUrl, "/api/auth/device", {
      method: "PATCH",
      token: created.token,
      body: { name: "Still Spoofed" },
    });
    expect(auth.getDevice(created.device.id)?.label).toBe("Main Projector");

    await auth.grant(created.device.id, "server", ["display"]);
    const preReconnectPrincipal = await auth.principalOfToken(created.token);
    expect(auth.has(preReconnectPrincipal, "server", "display")).toBe(true);
    const reconnectRes = await call(
      baseUrl,
      `/api/auth/devices/${encodeURIComponent(created.device.id)}/reconnect`,
      { method: "POST", token: admin.token },
    );
    expect(reconnectRes.status).toBe(201);
    const { secret } = (await reconnectRes.json()) as { secret: string };

    const freshBrowser = await register(baseUrl, "Fresh Browser");
    const reconnectedRes = await call(baseUrl, "/api/auth/links/redeem", {
      method: "POST",
      token: freshBrowser.token,
      body: { secret },
    });
    expect(reconnectedRes.status).toBe(200);
    const reconnected = (await reconnectedRes.json()) as {
      reconnected: boolean;
      device: { id: string; label?: string };
      token: string;
    };
    expect(reconnected.reconnected).toBe(true);
    expect(reconnected.device.id).toBe(created.device.id);
    expect(reconnected.device.label).toBe("Main Projector");
    expect(await auth.principalOfToken(created.token)).toEqual({});
    expect(auth.has(preReconnectPrincipal, "server", "display")).toBe(false);
    expect(
      auth.has(
        await auth.principalOfToken(reconnected.token),
        "server",
        "display",
      ),
    ).toBe(true);
  });

  it("notifies access refresh when revoking a device that only has group grants", async () => {
    const dataDir = await createDataDir();
    const refreshed: Array<{ deviceId: string; scope: string }> = [];
    const auth = await createAuth(dataDir, (deviceId, scope) => {
      refreshed.push({ deviceId, scope });
    });
    const admin = await auth.createDevice("Admin");
    await auth.grant(admin.device.id, "server", ["admin"]);
    const group = await auth.createGroup(
      { device: admin.device },
      "Session Guests",
    );
    await auth.grantSubject(`group:${group.id}`, "session:room-1", ["view"]);
    const guest = await auth.createDevice("Guest");
    await auth.updateGroup({ device: admin.device }, group.id, {
      addMembers: [`device:${guest.device.id}`],
    });
    refreshed.length = 0;

    expect(await auth.revokeDevice(guest.device.id)).toBe(true);
    expect(refreshed).toEqual([
      { deviceId: `device:${guest.device.id}`, scope: "session:room-1" },
    ]);
  });

  it("enforces finite device grant durations, idle expiry for unlabelled devices, make-permanent, and revoke-by-link", async () => {
    const dataDir = await createDataDir();
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const auth = await createDeviceAuth({
      dataDir,
      now: () => clock,
      deviceIdleTtlMs: 90 * 24 * 60 * 60 * 1000,
      manageRightFor: (scope) => ({ scope, right: "admin" }),
    });
    const admin = await auth.createDevice("Admin");
    await auth.grant(admin.device.id, "server", ["admin"]);
    const adminPrincipal = { device: admin.device };

    // Session link defaults to 24h device grant.
    const sessionLink = await auth.createLink(
      adminPrincipal,
      [{ scope: "session:sunday", rights: ["view"] }],
      { label: "Sunday Session" },
    );
    const guest1 = await auth.createDevice("Guest 1");
    const redeemed1 = await auth.redeemLink(sessionLink.secret, {
      device: guest1.device,
    });
    expect(redeemed1.ok).toBe(true);
    expect(auth.has({ device: guest1.device }, "session:sunday", "view")).toBe(
      true,
    );
    const grantsBefore = auth.listGrants(adminPrincipal, "session:sunday");
    expect(grantsBefore[0]?.expires).toBeDefined();
    expect(grantsBefore[0]?.linkLabels).toEqual(["Sunday Session"]);

    // Advance 25 hours: session grant expires automatically.
    clock += 25 * 60 * 60 * 1000;
    expect(auth.has({ device: guest1.device }, "session:sunday", "view")).toBe(
      false,
    );

    // Custom grantDurationMinutes + makeDeviceGrantsPermanent.
    const libLink = await auth.createLink(
      adminPrincipal,
      [{ scope: "library:hymns", rights: ["view"] }],
      { label: "Choir Hymns", grantDurationMinutes: 60 },
    );
    const guest2 = await auth.createDevice("Guest 2");
    await auth.redeemLink(libLink.secret, { device: guest2.device });
    expect(
      await auth.makeDeviceGrantsPermanent(adminPrincipal, guest2.device.id),
    ).toBe(true);
    clock += 2 * 60 * 60 * 1000;
    expect(auth.has({ device: guest2.device }, "library:hymns", "view")).toBe(
      true,
    );

    // Revoke devices by source link removes guest2.
    const revoked = await auth.revokeLinkDevices(
      adminPrincipal,
      libLink.link.id,
    );
    expect(revoked).toEqual({ revokedCount: 1 });
    expect(auth.has({ device: guest2.device }, "library:hymns", "view")).toBe(
      false,
    );

    // Idle expiry: unlabelled device expires after 90 days; labelled device stays active.
    const idleUnlabelled = await auth.createDevice("Phone");
    const idleLabelled = await auth.createDevice("Projector");
    await auth.setDeviceLabel(
      adminPrincipal,
      idleLabelled.device.id,
      "Main Projector",
    );
    await auth.grant(idleUnlabelled.device.id, "library:hymns", ["view"]);
    await auth.grant(idleLabelled.device.id, "library:hymns", ["view"]);
    clock += 91 * 24 * 60 * 60 * 1000;
    expect(
      auth.has({ device: idleUnlabelled.device }, "library:hymns", "view"),
    ).toBe(false);
    expect(
      auth.has({ device: idleLabelled.device }, "library:hymns", "view"),
    ).toBe(true);
  });
});
