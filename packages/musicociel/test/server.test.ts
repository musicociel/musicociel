import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
} from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openWorkingCopy } from "@musicociel/git-server";
import { extractSongMetadata } from "../src/core/index.js";
import {
  adminAccessMessage,
  applyPlanRefresh,
  advertisedUrls,
  cliUsageText,
  parseCliArgs,
  runCli,
  scanWorkingCopy,
  startServer,
} from "../src/server/start.js";
import type { RunningServer } from "../src/server/start.js";

const directories: string[] = [];
const runningServers: RunningServer[] = [];
const sessionRightsForTest = [
  "view",
  "setSong",
  "setSlide",
  "editPlan",
  "listParticipants",
  "admin",
];

async function createLibrary(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "musicociel-library-"));
  directories.push(path);
  await writeFile(join(path, "song.cho"), "{title: Test Song}\n[C]Hello\n");
  await writeFile(
    join(path, "service.musicociel"),
    "format: musicociel/1\ntype: setlist\ntitle: Service\nentries: []\n",
  );
  return path;
}

async function registerDevice(baseUrl: string, name = "Test device") {
  const response = await fetch(`${baseUrl}/api/auth/device`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (response.status !== 201) throw new Error("Device registration failed");
  return (await response.json()) as {
    token: string;
    device: { id: string; name: string };
  };
}

function testPrincipalResolver(
  devices: Map<
    string,
    {
      kind: "device" | "localhost";
      device: { id: string; name: string };
    }
  >,
) {
  return (req: IncomingMessage, token?: string) => {
    if (req.headers["x-test-principal"] === "anonymous") return {};
    const authorization = req.headers.authorization;
    const bearer =
      typeof authorization === "string" && authorization.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : undefined;
    const protocols = req.headers["sec-websocket-protocol"];
    const socketBearer =
      typeof protocols === "string"
        ? protocols
            .split(",")
            .map((part) => part.trim())
            .find((part) => part.startsWith("musicociel.bearer."))
            ?.slice("musicociel.bearer.".length)
        : undefined;
    const principal = devices.get(token ?? bearer ?? socketBearer ?? "");
    const testAdmin = { id: "test-admin", name: "Host", groups: [] };
    if (!principal) return { user: testAdmin };
    const device = {
      ...principal.device,
      code: "TEST-01",
      created: "",
      lastSeen: "",
    };
    return principal.kind === "localhost"
      ? { user: testAdmin, device }
      : { device };
  };
}

function requestWithHost(
  baseUrl: string,
  path: string,
  headers: Record<string, string>,
  method = "GET",
  body?: string,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, baseUrl),
      { headers, method },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | string) =>
          chunks.push(Buffer.from(chunk)),
        );
        response.on("end", () =>
          resolve(
            new Response(Buffer.concat(chunks), {
              status: response.statusCode,
            }),
          ),
        );
      },
    );
    request.once("error", reject);
    if (body === undefined) request.end();
    else request.end(body);
  });
}

async function redeemAccessLink(
  baseUrl: string,
  token: string,
  secret: string,
) {
  return fetch(`${baseUrl}/api/auth/links/redeem`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ secret }),
  });
}

async function grantServerAccess(
  server: RunningServer,
  baseUrl: string,
  name = "Test device",
) {
  const device = await registerDevice(baseUrl, name);
  const url = new URL(await server.createAccessLink());
  const secret = new URLSearchParams(url.hash.slice(1)).get("s");
  if (!secret) throw new Error("Access URL did not contain a secret");
  const redeemed = await redeemAccessLink(baseUrl, device.token, secret);
  if (redeemed.status !== 200) throw new Error("Server access link failed");
  return device;
}

async function connectBearerSocket(
  port: number,
  token: string,
  host = "musicociel.test",
): Promise<WebSocket> {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws`,
    ["musicociel", `musicociel.bearer.${token}`],
    { headers: { host: `${host}:${port}` } },
  );
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return socket;
}

function nextSocketMessage(
  socket: WebSocket,
  type: string,
  predicate: (message: Record<string, unknown>) => boolean = () => true,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", listener);
      reject(new Error(`Timed out waiting for ${type}`));
    }, 4000);
    const listener = (data: WebSocket.RawData) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      if (message.type !== type || !predicate(message)) return;
      clearTimeout(timer);
      socket.off("message", listener);
      resolve(message);
    };
    socket.on("message", listener);
  });
}

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.close()));
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("Musicociel server", () => {
  it("creates, protects, archives, and reuses managed libraries", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-managed-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["user:test-admin"],
      testPrincipalOf: (req: IncomingMessage) =>
        req.headers["x-test-principal"] === "anonymous"
          ? {}
          : { user: { id: "test-admin", name: "Host", groups: [] } },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const jsonHeaders = { "Content-Type": "application/json" };
    const forbidden = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: {
        ...jsonHeaders,
        "x-test-principal": "anonymous",
      },
      body: JSON.stringify({ name: "blocked", public: true }),
    });
    expect(forbidden.status).toBe(403);

    const invalidName = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ name: "../outside", public: true }),
    });
    expect(invalidName.status).toBe(400);
    expect(await invalidName.json()).toEqual({ error: "invalid_name" });

    const suppliedPath = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        name: "unsafe",
        public: true,
        path: libraryPath,
      }),
    });
    expect(suppliedPath.status).toBe(400);

    const created = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ name: "rehearsal", public: false }),
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ name: "rehearsal" });
    const duplicate = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ name: "REHEARSAL", public: true }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "exists" });

    const visibleToGuest = await fetch(`${baseUrl}/api/libraries`, {
      headers: { "x-test-principal": "anonymous" },
    });
    expect(await visibleToGuest.json()).toMatchObject([
      { name: "choir", source: "cli", public: true, rights: { view: true } },
    ]);
    expect(
      (
        await fetch(`${baseUrl}/api/libraries/rehearsal/publication.json`, {
          headers: { "x-test-principal": "anonymous" },
        })
      ).status,
    ).toBe(404);

    for (const method of ["PATCH", "DELETE"] as const) {
      const cliMutation = await fetch(`${baseUrl}/api/libraries/choir`, {
        method,
        ...(method === "PATCH"
          ? {
              headers: jsonHeaders,
              body: JSON.stringify({ public: false }),
            }
          : {}),
      });
      expect(cliMutation.status).toBe(403);
      expect(await cliMutation.json()).toEqual({ error: "cli_library" });
    }

    const device = await registerDevice(baseUrl, "Library guest");
    const scope = "library:rehearsal";
    const grant = await fetch(
      `${baseUrl}/api/auth/devices/${encodeURIComponent(device.device.id)}/grants`,
      {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({
          scope,
          add: ["view"],
          remove: [],
        }),
      },
    );
    expect(grant.status).toBe(204);
    const link = await fetch(`${baseUrl}/api/auth/links`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        grants: [{ scope, rights: ["view"] }],
        label: "Guest link",
      }),
    });
    expect(link.status).toBe(201);

    const madePrivate = await fetch(`${baseUrl}/api/libraries/rehearsal`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ public: true }),
    });
    expect(madePrivate.status).toBe(200);
    expect(await madePrivate.json()).toEqual({
      name: "rehearsal",
      public: true,
    });

    const removed = await fetch(`${baseUrl}/api/libraries/rehearsal`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    const archived = await readdir(join(dataDir, "libraries-removed"));
    expect(archived.some((entry) => entry.startsWith("rehearsal-"))).toBe(true);
    expect(await readdir(join(dataDir, "libraries"))).toEqual([]);
    expect(
      await (
        await fetch(
          `${baseUrl}/api/auth/grants?scope=${encodeURIComponent(scope)}`,
        )
      ).json(),
    ).toEqual([]);
    expect(
      await (
        await fetch(
          `${baseUrl}/api/auth/links?scope=${encodeURIComponent(scope)}`,
        )
      ).json(),
    ).toEqual([]);

    const reused = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ name: "rehearsal", public: false }),
    });
    expect(reused.status).toBe(201);
  });

  it("keeps managed libraries in standalone repositories under a parent repository", async () => {
    const parent = await mkdtemp(join(tmpdir(), "musicociel-parent-repo-"));
    directories.push(parent);
    execFileSync("git", ["init", "-b", "main", parent], { stdio: "ignore" });
    await writeFile(join(parent, "parent.txt"), "parent");
    execFileSync("git", ["-C", parent, "add", "parent.txt"]);
    execFileSync(
      "git",
      [
        "-C",
        parent,
        "-c",
        "user.name=Parent",
        "-c",
        "user.email=parent@example.test",
        "commit",
        "-m",
        "Parent",
      ],
      { stdio: "ignore" },
    );
    const parentHead = execFileSync(
      "git",
      ["-C", parent, "rev-parse", "HEAD"],
      { encoding: "utf8" },
    ).trim();
    const dataDir = join(parent, "data");
    await mkdir(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const created = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "isolated", public: false }),
    });
    expect(created.status).toBe(201);

    const libraryPath = join(dataDir, "libraries", "isolated");
    const library = server.libraries.get("isolated")!;
    const initialHead = await library.head();
    const put = await fetch(
      `${baseUrl}/api/libraries/isolated/files/song.cho`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": initialHead },
        body: "{title: Isolated song}\n",
      },
    );
    expect(put.status).toBe(200);
    expect(await readFile(join(libraryPath, ".git", "HEAD"), "utf8")).toContain(
      "refs/heads/main",
    );
    expect(
      execFileSync("git", ["-C", libraryPath, "rev-parse", "--show-toplevel"], {
        encoding: "utf8",
      }).trim(),
    ).toBe(libraryPath);
    expect(
      execFileSync("git", ["-C", parent, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim(),
    ).toBe(parentHead);

    runningServers.splice(runningServers.indexOf(server), 1);
    await server.close();
    await rm(join(libraryPath, ".git"), { recursive: true, force: true });
    const restarted = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(restarted);
    expect(restarted.libraries.get("isolated")?.dir).toBe(libraryPath);
    expect(
      execFileSync("git", ["-C", libraryPath, "rev-parse", "--show-toplevel"], {
        encoding: "utf8",
      }).trim(),
    ).toBe(libraryPath);
  });

  it("rolls back managed-library creation when metadata persistence fails", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-managed-save-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    await mkdir(join(dataDir, "libraries.json"));

    const response = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "rollback", public: false }),
    });
    expect(response.status).toBe(500);
    expect(await (await fetch(`${baseUrl}/api/libraries`)).json()).toEqual([]);
    expect(await readdir(join(dataDir, "libraries"))).toEqual([]);
  });

  it("authorizes private reads and new plan entries by library view rights", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-private-"));
    directories.push(dataDir);
    const principals = new Map<
      string,
      {
        kind: "device" | "localhost";
        device: { id: string; name: string };
      }
    >();
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      admins: ["user:test-admin"],
      testPrincipalOf: testPrincipalResolver(principals),
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const jsonHeaders = { "Content-Type": "application/json" };
    const created = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ name: "private", public: false }),
    });
    expect(created.status).toBe(201);
    const library = server.libraries.get("private")!;
    const initialHead = await library.head();
    const put = await fetch(`${baseUrl}/api/libraries/private/files/song.cho`, {
      method: "PUT",
      headers: { "X-Base-Commit": initialHead },
      body: "{title: Private song}\n[C]Private\n",
    });
    expect(put.ok).toBe(true);
    const head = await library.head();
    const entry = {
      id: "song-1",
      library: "private",
      path: "song.cho",
      commit: head,
    };

    const owner = await registerDevice(baseUrl, "Room owner");
    principals.set(owner.token, { kind: "localhost", device: owner.device });
    const ownerSocket = await connectBearerSocket(server.port, owner.token);
    const createdMessage = nextSocketMessage(ownerSocket, "created");
    const ownerJoinedMessage = nextSocketMessage(ownerSocket, "joined");
    ownerSocket.send(JSON.stringify({ type: "create", plan: [entry] }));
    const room = String((await createdMessage).room);
    await ownerJoinedMessage;

    const guest = await registerDevice(baseUrl, "Session guest");
    principals.set(guest.token, { kind: "device", device: guest.device });
    const sessionGrant = await fetch(
      `${baseUrl}/api/auth/devices/${encodeURIComponent(guest.device.id)}/grants`,
      {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({
          scope: `session:${room}`,
          add: ["view", "editPlan"],
          remove: [],
        }),
      },
    );
    expect(sessionGrant.status).toBe(204);
    const guestHeaders = { Authorization: `Bearer ${guest.token}` };
    expect(
      await (
        await fetch(`${baseUrl}/api/libraries`, {
          headers: guestHeaders,
        })
      ).json(),
    ).toEqual([]);
    expect(
      (
        await fetch(`${baseUrl}/api/libraries/private/publication.json`, {
          headers: guestHeaders,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/libraries/private/files/song.cho`, {
          headers: guestHeaders,
        })
      ).status,
    ).toBe(404);
    const pinned = await fetch(
      `${baseUrl}/api/libraries/private/at/${head}/song.cho`,
      { headers: guestHeaders },
    );
    expect(pinned.status).toBe(200);
    expect(await pinned.text()).toContain("Private");
    expect(
      (
        await fetch(
          `${baseUrl}/api/libraries/private/at/${initialHead}/song.cho`,
          { headers: guestHeaders },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/libraries/private/at/${head}/other.cho`, {
          headers: guestHeaders,
        })
      ).status,
    ).toBe(404);

    const guestSocket = await connectBearerSocket(server.port, guest.token);
    const guestJoined = nextSocketMessage(guestSocket, "joined");
    guestSocket.send(JSON.stringify({ type: "join", room }));
    const joined = await guestJoined;
    const invalidPlan = nextSocketMessage(
      guestSocket,
      "error",
      (message) => message.code === "invalid_plan",
    );
    guestSocket.send(
      JSON.stringify({
        type: "setPlan",
        room,
        baseVersion: joined.planVersion,
        entries: [entry, { ...entry, id: "song-2" }],
      }),
    );
    expect(await invalidPlan).toMatchObject({ code: "invalid_plan" });

    const observer = await connectBearerSocket(server.port, owner.token);
    const observedJoin = nextSocketMessage(observer, "joined");
    observer.send(JSON.stringify({ type: "join", room }));
    expect((await observedJoin).plan).toEqual([entry]);
    ownerSocket.close();
    guestSocket.close();
    observer.close();
  });

  it("allows plan edits that retain pins from a removed library", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-removed-plan-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const created = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "retired", public: false }),
    });
    expect(created.status).toBe(201);

    const managedLibrary = server.libraries.get("retired")!;
    const initialHead = await managedLibrary.head();
    const put = await fetch(`${baseUrl}/api/libraries/retired/files/song.cho`, {
      method: "PUT",
      headers: { "X-Base-Commit": initialHead },
      body: "{title: Retired song}\n",
    });
    expect(put.status).toBe(200);
    const pinnedEntry = {
      id: "retired-song",
      library: "retired",
      path: "song.cho",
      commit: (await put.json()).commit as string,
    };
    const addedEntry = {
      id: "choir-song",
      library: "choir",
      path: "song.cho",
      commit: await server.libraries.get("choir")!.head(),
    };

    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const createdMessage = nextSocketMessage(socket, "created");
    const joinedMessage = nextSocketMessage(socket, "joined");
    socket.send(JSON.stringify({ type: "create", plan: [pinnedEntry] }));
    const room = String((await createdMessage).room);
    const joined = await joinedMessage;

    const removed = await fetch(`${baseUrl}/api/libraries/retired`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);

    const updatedPlan = nextSocketMessage(socket, "plan");
    socket.send(
      JSON.stringify({
        type: "setPlan",
        room,
        baseVersion: Number(joined.planVersion),
        entries: [pinnedEntry, addedEntry],
      }),
    );
    expect((await updatedPlan).plan).toMatchObject([pinnedEntry, addedEntry]);
    socket.close();
  });

  it("uses the device pseudo for managed-library and file commits", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-authors-"));
    directories.push(dataDir);
    const principals = new Map<
      string,
      {
        kind: "device" | "localhost";
        device: { id: string; name: string };
      }
    >();
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      admins: ["user:test-admin"],
      testPrincipalOf: testPrincipalResolver(principals),
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const device = await registerDevice(baseUrl, "Band keyboard");
    principals.set(device.token, { kind: "device", device: device.device });
    expect(
      (
        await fetch(
          `${baseUrl}/api/auth/devices/${encodeURIComponent(device.device.id)}/grants`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope: "server", add: ["admin"] }),
          },
        )
      ).status,
    ).toBe(204);
    const headers = {
      Authorization: `Bearer ${device.token}`,
      "Content-Type": "application/json",
    };
    const created = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "authors", public: true }),
    });
    expect(created.status).toBe(201);
    const libraryPath = join(dataDir, "libraries", "authors");
    const author = execFileSync(
      "git",
      ["-C", libraryPath, "log", "-1", "--format=%an <%ae>"],
      { encoding: "utf8" },
    ).trim();
    const expectedAuthor = `${device.device.name} <${device.device.id}@musicociel.invalid>`;
    expect(author).toBe(expectedAuthor);

    const baseCommit = await server.libraries.get("authors")!.head();
    const put = await fetch(`${baseUrl}/api/libraries/authors/files/song.cho`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${device.token}`,
        "X-Base-Commit": baseCommit,
      },
      body: "{title: Authored}\n[C]Words\n",
    });
    expect(put.ok).toBe(true);
    let commitAuthor = execFileSync(
      "git",
      ["-C", libraryPath, "log", "-1", "--format=%an <%ae>"],
      { encoding: "utf8" },
    ).trim();
    expect(commitAuthor).toBe(expectedAuthor);

    const deleteResponse = await fetch(
      `${baseUrl}/api/libraries/authors/files/song.cho`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${device.token}`,
          "X-Base-Commit": await server.libraries.get("authors")!.head(),
        },
      },
    );
    expect(deleteResponse.ok).toBe(true);
    commitAuthor = execFileSync(
      "git",
      ["-C", libraryPath, "log", "-1", "--format=%an <%ae>"],
      { encoding: "utf8" },
    ).trim();
    expect(commitAuthor).toBe(expectedAuthor);

    const localhostLibrary = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "localhost", public: true }),
    });
    expect(localhostLibrary.status).toBe(201);
    expect(
      execFileSync(
        "git",
        [
          "-C",
          join(dataDir, "libraries", "localhost"),
          "log",
          "-1",
          "--format=%an <%ae>",
        ],
        { encoding: "utf8" },
      ).trim(),
    ).toBe("Host <test-admin@musicociel.invalid>");
  });

  it("never advertises implicit localhost admin access", () => {
    const expected =
      "Use --pair=admin to create a one-use admin link, or --admin <subject> to configure admins.";
    expect(adminAccessMessage("192.168.1.12", 8080)).toBe(expected);
    expect(adminAccessMessage("0.0.0.0", 8080)).toBe(expected);
    expect(adminAccessMessage("[::]", 8080)).toBe(expected);
  });

  it("binds a bracketed IPv6 host while retaining its URL form", async (context) => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-ipv6-"));
    directories.push(dataDir);
    let server: RunningServer;
    try {
      server = await startServer({
        dataDir,
        port: 0,
        host: "[::1]",
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAFNOSUPPORT" || code === "EADDRNOTAVAIL") {
        context.skip();
        return;
      }
      throw error;
    }
    runningServers.push(server);
    expect(server.host).toBe("[::1]");
    expect(
      (await fetch(`http://[::1]:${server.port}/server.json`)).status,
    ).toBe(200);
  });

  it("advertises all interfaces only for wildcard bind addresses", () => {
    const interfaces = {
      eth0: [
        {
          address: "10.0.0.2",
          family: "IPv4",
          internal: false,
        },
        {
          address: "192.168.1.12",
          family: "IPv4",
          internal: false,
        },
      ],
      eth1: [
        { address: "fd12:3456::2", family: "IPv6", internal: false },
        { address: "2001:db8::2", family: "IPv6", internal: false },
        { address: "fe80::2", family: "IPv6", internal: false },
      ],
      lo: [
        {
          address: "127.0.0.1",
          family: "IPv4",
          internal: true,
        },
      ],
    } as unknown as ReturnType<typeof networkInterfaces>;

    expect(advertisedUrls("127.0.0.1", 8080, interfaces)).toEqual([
      "http://127.0.0.1:8080",
    ]);
    expect(advertisedUrls("0.0.0.0", 8080, interfaces)).toEqual([
      "http://10.0.0.2:8080",
      "http://192.168.1.12:8080",
    ]);
    expect(advertisedUrls("::", 8080, interfaces)).toEqual([
      "http://10.0.0.2:8080",
      "http://192.168.1.12:8080",
      "http://[fd12:3456::2]:8080",
      "http://[2001:db8::2]:8080",
    ]);
    expect(advertisedUrls("192.168.1.12", 8080, interfaces)).toEqual([
      "http://192.168.1.12:8080",
    ]);
    expect(advertisedUrls("2001:db8::2", 8080, interfaces)).toEqual([
      "http://[2001:db8::2]:8080",
    ]);
    expect(
      advertisedUrls("::", 8080, {
        lo: [{ address: "::1", family: "IPv6", internal: true }],
      } as unknown as ReturnType<typeof networkInterfaces>),
    ).toEqual([]);
  });

  it("prints a one-use bootstrap admin link on first run, none when admins exist, and one link with --pair", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-cli-access-"));
    directories.push(dataDir);
    const args = [
      "--lib",
      `choir=${libraryPath}`,
      "--data",
      dataDir,
      "--host",
      "127.0.0.1",
      "--port",
      "0",
    ];
    const firstRunOutput: string[] = [];
    const firstRun = await runCli(args, (line) => firstRunOutput.push(line));
    runningServers.push(firstRun);
    expect(
      firstRunOutput.some((line) => line.startsWith("Initial admin link: ")),
    ).toBe(true);
    expect(firstRunOutput.some((line) => line.includes("▀"))).toBe(true);
    await firstRun.close();
    runningServers.splice(runningServers.indexOf(firstRun), 1);

    const seededOutput: string[] = [];
    const seeded = await runCli([...args, "--admin", "user:alice"], (line) =>
      seededOutput.push(line),
    );
    runningServers.push(seeded);
    expect(
      seededOutput.some((line) => line.startsWith("Initial admin link:")),
    ).toBe(false);
    expect(seededOutput.some((line) => line.startsWith("Access link:"))).toBe(
      false,
    );
    await seeded.close();
    runningServers.splice(runningServers.indexOf(seeded), 1);

    const pairOutput: string[] = [];
    const paired = await runCli(
      [...args, "--admin", "user:alice", "--pair=edit,edit"],
      (line) => pairOutput.push(line),
    );
    runningServers.push(paired);
    const links = pairOutput.filter((line) => line.startsWith("Access link: "));
    expect(links).toHaveLength(1);
    expect(pairOutput.some((line) => line.includes("▀"))).toBe(true);
    const accessUrl = new URL(links[0]!.slice("Access link: ".length));
    expect(accessUrl.pathname).toBe("/join");
    const linkState = JSON.parse(
      await readFile(join(dataDir, "auth/links.json"), "utf8"),
    ) as Array<{
      grants: Array<{ scope: string; rights: string[] }>;
      maxUses: number;
      created: string;
      expires: string;
    }>;
    const pairLink = linkState.find((link) =>
      link.grants.some(
        (g) => g.scope === "server" && g.rights.includes("edit"),
      ),
    );
    expect(pairLink).toMatchObject({
      grants: [{ scope: "server", rights: ["edit"] }],
      maxUses: 1,
    });
    expect(
      new Date(pairLink!.expires).getTime() -
        new Date(pairLink!.created).getTime(),
    ).toBe(15 * 60 * 1000);
  });

  it("rejects empty CLI library paths", () => {
    expect(() => parseCliArgs(["--lib", "choir="])).toThrow();
    expect(() => parseCliArgs([""])).toThrow();
    expect(parseCliArgs(["--pair"]).pairRights).toEqual([
      "edit",
      "createSessions",
    ]);
    expect(parseCliArgs(["--pair=edit"]).pairRights).toEqual(["edit"]);
    expect(() => parseCliArgs(["--pair=unknown"])).toThrow();
  });

  it("documents empty startup and managed-library CLI behavior", () => {
    expect(cliUsageText()).toContain("the server starts empty");
    expect(cliUsageText()).toContain("data/libraries/<name>");
  });

  it("serves the app shell for deep links but not missing server endpoints", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-spa-data-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const home = await fetch(baseUrl);
    const homeBody = await home.text();
    if (home.headers.get("content-type")?.includes("text/html")) {
      expect(homeBody).toContain("<!doctype html>");
      for (const path of ["/session/x", "/lib/choir/song/song.cho"]) {
        const response = await fetch(`${baseUrl}${path}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        expect(await response.text()).toBe(homeBody);
      }
      expect(
        (await fetch(`${baseUrl}/manifest.webmanifest`)).headers.get(
          "content-type",
        ),
      ).toContain("application/manifest+json");
    } else {
      expect(home.headers.get("content-type")).toContain("text/plain");
      expect(homeBody).toContain("client not built");
      for (const path of ["/session/x", "/lib/choir/song/song.cho"]) {
        const response = await fetch(`${baseUrl}${path}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/plain");
        expect(await response.text()).toBe(homeBody);
      }
    }

    const missingApi = await fetch(`${baseUrl}/api/not-found`);
    expect(missingApi.status).toBe(404);
    expect(await missingApi.text()).not.toBe(homeBody);
    const serverInfoResponse = await fetch(`${baseUrl}/server.json`);
    expect(serverInfoResponse.status).toBe(200);
    const serverInfo = (await serverInfoResponse.json()) as {
      urls: string[];
    };
    expect(serverInfo.urls).toEqual([`http://127.0.0.1:${server.port}`]);
    expect((await fetch(`${baseUrl}/ws`)).status).toBe(404);
  });

  it("serves OpenSong and XML static files as plain text with nosniff", async () => {
    const clientRoot = new URL("../build/client/", import.meta.url);
    const fileNames = [
      "musicociel-nosniff-test.opensong",
      "musicociel-nosniff-test.xml",
    ];
    await mkdir(clientRoot, { recursive: true });
    await Promise.all(
      fileNames.map((name) =>
        writeFile(new URL(name, clientRoot), "<song>Original test text</song>"),
      ),
    );
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-nosniff-"));
    directories.push(dataDir);

    try {
      const server = await startServer({
        dataDir,
        port: 0,
        host: "127.0.0.1",
      });
      runningServers.push(server);
      const baseUrl = `http://127.0.0.1:${server.port}`;

      for (const name of fileNames) {
        const response = await fetch(`${baseUrl}/${name}`);
        expect(response.headers.get("content-type")).toBe(
          "text/plain; charset=utf-8",
        );
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(await response.text()).toBe("<song>Original test text</song>");
      }
    } finally {
      await Promise.all(
        fileNames.map((name) => rm(new URL(name, clientRoot), { force: true })),
      );
    }
  });

  it("falls back to the SPA shell for unsafe paths and rejects traversal", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-static-path-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const home = await fetch(baseUrl);
    const homeBody = await home.text();

    for (const path of [
      "/C:foo",
      "/..%5Csecret",
      "/%00",
      "/lib/choir/song/a:b.cho",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(homeBody);
    }
    expect((await fetch(`${baseUrl}/%2e%2e%2Fsecret`)).status).toBe(403);
  });

  it("rejects duplicate library names in the CLI and server config", async () => {
    expect(() =>
      parseCliArgs(["--lib", "Choir=/tmp/first", "--lib", "choir=/tmp/second"]),
    ).toThrow("Duplicate library name: choir");
    expect(() =>
      parseCliArgs(["--lib", "choir=/tmp/first", "--lib", "choir=/tmp/second"]),
    ).toThrow("Duplicate library name: choir");
    expect(() => parseCliArgs(["--lib", "invalid name=/tmp/library"])).toThrow(
      "Invalid library name: invalid name",
    );

    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-duplicate-lib-"));
    directories.push(dataDir);
    await expect(
      startServer({
        dataDir,
        libraries: [
          { name: "choir", path: libraryPath },
          { name: "choir", path: libraryPath },
        ],
      }),
    ).rejects.toThrow("Duplicate library name: choir");
  });

  it("publishes a subfolder library with paths relative to that folder", async () => {
    const parent = await mkdtemp(join(tmpdir(), "musicociel-parent-repo-"));
    directories.push(parent);
    const libraryPath = join(parent, "songs");
    await mkdir(libraryPath);
    await writeFile(join(libraryPath, "song.cho"), "{title: Song}\n");
    await writeFile(join(parent, "secret.txt"), "private");
    await openWorkingCopy(parent, { init: true });

    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-subfolder-data-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const head = (
      (await (await fetch(`${baseUrl}/api/libraries`)).json()) as Array<{
        head: string;
      }>
    )[0]!.head;
    const publication = (await (
      await fetch(`${baseUrl}/api/libraries/choir/publication.json`)
    ).json()) as { files: Array<{ path: string }> };

    expect(publication.files.map(({ path }) => path)).toEqual(["song.cho"]);
    expect(
      (await fetch(`${baseUrl}/api/libraries/choir/at/${head}/secret.txt`))
        .status,
    ).toBe(404);
  });

  it("closes live timers when the HTTP server cannot listen", async () => {
    const libraryPath = await createLibrary();
    await openWorkingCopy(libraryPath, { init: true });
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-listen-failure-"));
    directories.push(dataDir);
    const occupied = createHttpServer();
    await new Promise<void>((resolveListen, reject) => {
      occupied.once("error", reject);
      occupied.listen(0, "127.0.0.1", resolveListen);
    });
    const address = occupied.address();
    if (!address || typeof address === "string")
      throw new Error("Expected an occupied TCP port");

    vi.useFakeTimers();
    try {
      const timerCount = vi.getTimerCount();
      await expect(
        startServer({
          dataDir,
          port: address.port,
          host: "127.0.0.1",
          libraries: { choir: libraryPath },
        }),
      ).rejects.toMatchObject({ code: "EADDRINUSE" });
      expect(vi.getTimerCount()).toBe(timerCount);
    } finally {
      vi.useRealTimers();
      await new Promise<void>((resolveClose, rejectClose) => {
        occupied.close((error) =>
          error ? rejectClose(error) : resolveClose(),
        );
      });
    }
  });

  it("uses an explicit CLI name for a path containing spaces", async () => {
    const parent = await mkdtemp(join(tmpdir(), "musicociel-cli-"));
    directories.push(parent);
    const libraryPath = join(parent, "Choir Songs");
    await mkdir(libraryPath);
    await writeFile(join(libraryPath, "song.cho"), "choir song");
    const parsed = parseCliArgs(["--lib", `choir=${libraryPath}`]);
    expect(parsed.config.libraries).toMatchObject([
      { name: "choir", path: libraryPath },
    ]);

    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-cli-data-"));
    directories.push(dataDir);
    const server = await startServer({
      ...parsed.config,
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);

    const response = await fetch(
      `http://127.0.0.1:${server.port}/api/libraries/choir/files/song.cho`,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("choir song");
  });

  it("serves drive-relative filenames but rejects drive-absolute paths", async () => {
    const libraryPath = await createLibrary();
    await writeFile(join(libraryPath, "D: Morning.cho"), "drive-relative");
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-drive-path-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}/api/libraries/choir/files/`;

    const valid = await fetch(`${baseUrl}D:%20Morning.cho`);
    expect(valid.status).toBe(200);
    expect(await valid.text()).toBe("drive-relative");

    const invalid = await fetch(`${baseUrl}C:/foo`, {
      method: "PUT",
      body: "invalid",
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_path" });
  });

  it("refuses a data directory inside a realpath-aliased library", async () => {
    const libraryPath = await createLibrary();
    const libraryAlias = join(libraryPath, "..", "musicociel-library-alias");
    await symlink(libraryPath, libraryAlias, "dir");
    directories.push(libraryAlias);

    await expect(
      startServer({
        dataDir: join(libraryPath, "data"),
        port: 0,
        host: "127.0.0.1",
        libraries: { choir: libraryAlias },
      }),
    ).rejects.toThrow(/Data directory must not be inside or equal to library/);
  });

  it("refuses configured libraries inside the data directory", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-nested-library-"));
    directories.push(dataDir);
    const parsed = parseCliArgs([
      "--data",
      dataDir,
      "--lib",
      `s=${join(dataDir, "sessions")}`,
    ]);

    await expect(startServer(parsed.config)).rejects.toThrow(
      /Library "s" must not be inside or equal to the data directory/,
    );
  });

  it("serves read APIs, protects edits, handles conflicts and creates live rooms", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-data-"));
    directories.push(dataDir);
    const serverConfig = {
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["user:test-admin"],
      testPrincipalOf: (req: IncomingMessage) =>
        req.headers["x-test-principal"] === "anonymous"
          ? {}
          : { user: { id: "test-admin", name: "Host", groups: [] } },
    };
    const server = await startServer(serverConfig);
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const clientPage = await fetch(baseUrl);
    expect(clientPage.status).toBe(200);
    const clientPageBody = await clientPage.text();
    if (clientPage.headers.get("content-type")?.includes("text/html"))
      expect(clientPageBody).toContain("<!doctype html>");
    else expect(clientPageBody).toContain("client not built");
    expect(await (await fetch(`${baseUrl}/server.json`)).json()).toMatchObject({
      app: "musicociel",
      capabilities: { edit: true, sessions: true },
      auth: { deviceTokens: true, accessLinks: true },
    });
    expect(await (await fetch(`${baseUrl}/api/config`)).json()).toMatchObject({
      superuser: true,
      canManageAccess: true,
      rights: { server: ["admin", "edit", "createSessions"] },
    });
    const listed = (await (
      await fetch(`${baseUrl}/api/libraries`)
    ).json()) as Array<{ name: string; head: string }>;
    expect(listed[0]?.name).toBe("choir");
    const initialHead = listed[0]!.head;
    const scan = await scanWorkingCopy(server.libraries.get("choir")!);
    expect(scan.songs).toMatchObject([
      { path: "song.cho", title: "Test Song" },
    ]);
    expect(scan.setlists).toEqual(["service.musicociel"]);
    expect(extractSongMetadata("untitled_song.cho", "plain lyrics").title).toBe(
      "untitled song",
    );
    const publicationResponse = await fetch(
      `${baseUrl}/api/libraries/choir/publication.json`,
    );
    expect(publicationResponse.headers.get("etag")).toBe(`"${initialHead}"`);
    const publication = (await publicationResponse.json()) as {
      base: string;
      files: unknown[];
    };
    expect(publication.base).toBe(`at/${initialHead}/`);
    expect(publication.files).toHaveLength(2);
    const cachedResponse = await fetch(
      `${baseUrl}/api/libraries/choir/at/${initialHead}/song.cho`,
    );
    expect(cachedResponse.headers.get("cache-control")).toContain("immutable");
    expect(cachedResponse.headers.get("etag")).toBe(`"${initialHead}"`);
    expect(await cachedResponse.text()).toContain("Test Song");
    const currentResponse = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
    );
    expect(currentResponse.headers.get("cache-control")).toBe("no-cache");
    expect(currentResponse.headers.get("etag")).toBe(`"${initialHead}"`);
    expect(
      (await fetch(`${baseUrl}/api/libraries/choir/files/missing.cho`)).status,
    ).toBe(404);
    const missingDelete = await fetch(
      `${baseUrl}/api/libraries/choir/files/missing-delete.cho`,
      { method: "DELETE" },
    );
    expect(missingDelete.status).toBe(404);
    expect(await missingDelete.json()).toEqual({ error: "not_found" });
    expect(
      (await fetch(`${baseUrl}/api/libraries/choir/files/.git/config`)).status,
    ).toBe(400);
    expect(
      (await fetch(`${baseUrl}/api/libraries/choir/files/.GIT/config`)).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/libraries/choir/files/a/.Git/x`, {
          method: "PUT",
          body: "blocked",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(
          `${baseUrl}/api/libraries/choir/files/song.cho?commit=${initialHead}`,
        )
      ).status,
    ).toBe(400);
    expect(
      (await fetch(`${baseUrl}/api/libraries/choir/at/invalid/song.cho`))
        .status,
    ).toBe(400);
    expect(
      (
        await fetch(
          `${baseUrl}/api/libraries/choir/at/${"0".repeat(40)}/song.cho`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(
          `${baseUrl}/api/libraries/choir/at/${initialHead}/missing.cho`,
        )
      ).status,
    ).toBe(404);
    const notModified = await fetch(
      `${baseUrl}/api/libraries/choir/publication.json`,
      { headers: { "If-None-Match": `"${initialHead}"` } },
    );
    expect(notModified.status).toBe(304);

    const anonymousWrite = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: { "x-test-principal": "anonymous" },
        body: "denied",
      },
    );
    expect(anonymousWrite.status).toBe(403);
    const unknownBaseWrite = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": "0".repeat(40) },
        body: "invalid base",
      },
    );
    expect(unknownBaseWrite.status).toBe(404);
    const write = await fetch(`${baseUrl}/api/libraries/choir/files/song.cho`, {
      method: "PUT",
      headers: { "X-Base-Commit": initialHead },
      body: "{title: Updated}\n",
    });
    expect(write.status).toBe(200);
    const updated = (await write.json()) as { commit: string };
    const conflict = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": initialHead },
        body: "stale",
      },
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: "conflict",
      head: updated.commit,
    });
    const createdFile = await fetch(
      `${baseUrl}/api/libraries/choir/files/extra.cho`,
      { method: "PUT", body: "extra" },
    );
    expect(createdFile.status).toBe(200);
    const deletedFile = await fetch(
      `${baseUrl}/api/libraries/choir/files/extra.cho`,
      { method: "DELETE" },
    );
    expect(deletedFile.status).toBe(200);
    await writeFile(join(libraryPath, "song.cho"), "external dirty");
    const dirty = await fetch(`${baseUrl}/api/libraries/choir/files/song.cho`, {
      method: "DELETE",
    });
    expect(dirty.status).toBe(409);
    expect(await dirty.json()).toEqual({ error: "dirty" });

    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const next = (type: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${type}`)),
          3000,
        );
        const listener = (data: WebSocket.RawData) => {
          const message = JSON.parse(data.toString()) as Record<
            string,
            unknown
          >;
          if (message.type !== type) return;
          clearTimeout(timer);
          socket.off("message", listener);
          resolve(message);
        };
        socket.on("message", listener);
      });
    socket.send(JSON.stringify({ type: "create", plan: [] }));
    const created = await next("created");
    const joiner = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      joiner.once("open", resolve);
      joiner.once("error", reject);
    });
    joiner.send(JSON.stringify({ type: "join", room: created.room }));
    const joined = await new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timed out waiting for joined")),
          3000,
        );
        joiner.on("message", (data) => {
          const message = JSON.parse(data.toString()) as Record<
            string,
            unknown
          >;
          if (message.type === "joined") {
            clearTimeout(timer);
            resolve(message);
          }
        });
      },
    );
    expect(joined).toMatchObject({ plan: [] });
    socket.close();
    joiner.close();
  });

  it("starts with no libraries when no CLI library was supplied", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-empty-start-"));
    directories.push(dataDir);
    const server = await startServer({ dataDir, port: 0, host: "127.0.0.1" });
    runningServers.push(server);
    expect([...server.libraries.keys()]).toEqual([]);
    expect(
      await (
        await fetch(`http://127.0.0.1:${server.port}/api/libraries`)
      ).json(),
    ).toEqual([]);

    runningServers.splice(runningServers.indexOf(server), 1);
    await server.close();
    const restarted = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(restarted);
    expect([...restarted.libraries.keys()]).toEqual([]);
  });

  it("authenticates WebSockets with bearer subprotocols, not query tokens", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-ws-auth-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const device = await registerDevice(baseUrl);
    const accessUrl = new URL(await server.createAccessLink());
    const secret = new URLSearchParams(accessUrl.hash.slice(1)).get("s");
    expect(secret).toBeTruthy();
    const redeemed = await redeemAccessLink(baseUrl, device.token, secret!);
    expect(redeemed.status).toBe(200);
    const token = device.token;
    const host = `evil.example:${server.port}`;
    const options = {
      headers: { host, origin: `http://${host}` },
    };
    const wsUrl = `ws://127.0.0.1:${server.port}/ws`;
    const open = (socket: WebSocket) =>
      new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
    const nextMessage = (socket: WebSocket, type: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${type}`)),
          3000,
        );
        const listener = (data: WebSocket.RawData) => {
          const message = JSON.parse(data.toString()) as Record<
            string,
            unknown
          >;
          if (message.type !== type) return;
          clearTimeout(timer);
          socket.off("message", listener);
          resolve(message);
        };
        socket.on("message", listener);
      });

    const querySocket = new WebSocket(
      `${wsUrl}?token=${encodeURIComponent(token)}`,
      options,
    );
    await open(querySocket);
    const queryError = nextMessage(querySocket, "error");
    querySocket.send(JSON.stringify({ type: "create", plan: [] }));
    expect(await queryError).toMatchObject({ code: "forbidden" });
    querySocket.close();

    const bearerSocket = new WebSocket(
      wsUrl,
      ["musicociel", `musicociel.bearer.${token}`],
      options,
    );
    await open(bearerSocket);
    expect(bearerSocket.protocol).toBe("musicociel");
    const created = nextMessage(bearerSocket, "created");
    bearerSocket.send(JSON.stringify({ type: "create", plan: [] }));
    await created;
    bearerSocket.close();
  });

  it("grants session creators every right and filters accessible sessions", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-session-rights-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const owner = await grantServerAccess(server, baseUrl, "Song leader");
    const socket = await connectBearerSocket(server.port, owner.token);
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(
      JSON.stringify({ type: "create", plan: [], title: "Practice" }),
    );
    const room = String((await created).room);
    await joined;

    const authHeaders = {
      Host: "musicociel.test",
      Authorization: `Bearer ${owner.token}`,
    };
    const grantResponse = await fetch(
      `${baseUrl}/api/auth/grants?scope=${encodeURIComponent(`session:${room}`)}`,
      { headers: authHeaders },
    );
    const grants = (await grantResponse.json()) as Array<{ rights: string[] }>;
    expect(grants[0]?.rights).toEqual([
      "view",
      "setSong",
      "setSlide",
      "editPlan",
      "listParticipants",
      "admin",
    ]);
    const ownerSessions = await requestWithHost(baseUrl, "/api/sessions", {
      host: "musicociel.test",
      authorization: `Bearer ${owner.token}`,
    });
    expect(await ownerSessions.json()).toMatchObject([
      { id: room, title: "Practice", rights: sessionRightsForTest },
    ]);

    const linkResponse = await fetch(`${baseUrl}/api/auth/links`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        grants: [{ scope: `session:${room}`, rights: ["view"] }],
        label: "Follow",
      }),
    });
    expect(linkResponse.status).toBe(201);
    const { secret } = (await linkResponse.json()) as { secret: string };
    const follower = await registerDevice(baseUrl, "Follower");
    expect(
      (await redeemAccessLink(baseUrl, follower.token, secret)).status,
    ).toBe(200);
    const followerSessions = await requestWithHost(baseUrl, "/api/sessions", {
      host: "musicociel.test",
      authorization: `Bearer ${follower.token}`,
    });
    expect(await followerSessions.json()).toMatchObject([
      { id: room, rights: ["view"] },
    ]);
    const noAccess = await registerDevice(baseUrl, "No access");
    const emptySessions = await requestWithHost(baseUrl, "/api/sessions", {
      host: "musicociel.test",
      authorization: `Bearer ${noAccess.token}`,
    });
    expect(await emptySessions.json()).toEqual([]);

    const managerLinkResponse = await fetch(`${baseUrl}/api/auth/links`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        grants: [{ scope: `session:${room}`, rights: ["view", "admin"] }],
        label: "People manager",
      }),
    });
    expect(managerLinkResponse.status).toBe(201);
    const managerLink = (await managerLinkResponse.json()) as {
      secret: string;
    };
    const manager = await registerDevice(baseUrl, "Rights manager");
    expect(
      (await redeemAccessLink(baseUrl, manager.token, managerLink.secret))
        .status,
    ).toBe(200);
    const managerSocket = await connectBearerSocket(server.port, manager.token);
    const managerJoined = nextSocketMessage(managerSocket, "joined");
    managerSocket.send(JSON.stringify({ type: "join", room }));
    expect(await managerJoined).toMatchObject({
      room,
      participants: expect.arrayContaining([
        expect.objectContaining({ id: manager.device.id }),
      ]),
    });

    const ended = nextSocketMessage(socket, "ended");
    socket.send(JSON.stringify({ type: "end", room }));
    await ended;
    await vi.waitFor(async () => {
      const grants = JSON.parse(
        await readFile(join(dataDir, "auth/grants.json"), "utf8"),
      ) as Array<{ scope: string }>;
      const links = JSON.parse(
        await readFile(join(dataDir, "auth/links.json"), "utf8"),
      ) as Array<{ scope: string }>;
      expect(grants.some((grant) => grant.scope === `session:${room}`)).toBe(
        false,
      );
      expect(links.some((link) => link.scope === `session:${room}`)).toBe(
        false,
      );
    });
    managerSocket.close();
    socket.close();
  });

  it("uses a renamed device name when it joins after opening its socket", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-join-rename-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const owner = await grantServerAccess(server, baseUrl, "Session owner");
    const ownerSocket = await connectBearerSocket(server.port, owner.token);
    const created = nextSocketMessage(ownerSocket, "created");
    const ownerJoined = nextSocketMessage(ownerSocket, "joined");
    ownerSocket.send(JSON.stringify({ type: "create", plan: [] }));
    const room = String((await created).room);
    await ownerJoined;

    const linkResponse = await fetch(`${baseUrl}/api/auth/links`, {
      method: "POST",
      headers: {
        Host: `musicociel.test:${server.port}`,
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        grants: [{ scope: `session:${room}`, rights: ["view"] }],
        label: "Follow",
      }),
    });
    expect(linkResponse.status).toBe(201);
    const { secret } = (await linkResponse.json()) as { secret: string };
    const follower = await registerDevice(baseUrl, "Guest");
    expect(
      (await redeemAccessLink(baseUrl, follower.token, secret)).status,
    ).toBe(200);

    const followerSocket = await connectBearerSocket(
      server.port,
      follower.token,
    );
    const renamed = await fetch(`${baseUrl}/api/auth/device`, {
      method: "PATCH",
      headers: {
        Host: `musicociel.test:${server.port}`,
        Authorization: `Bearer ${follower.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Phone A" }),
    });
    expect(renamed.status).toBe(200);

    const joined = nextSocketMessage(followerSocket, "joined");
    const participants = nextSocketMessage(
      ownerSocket,
      "participants",
      (message) =>
        Array.isArray(message.participants) &&
        message.participants.some(
          (participant) =>
            typeof participant === "object" &&
            participant !== null &&
            "name" in participant &&
            participant.name === "Phone A",
        ),
    );
    followerSocket.send(JSON.stringify({ type: "join", room }));
    expect(await joined).toMatchObject({ room, plan: [] });
    expect((await participants).participants).toContainEqual(
      expect.objectContaining({
        id: follower.device.id,
        name: "Phone A",
        online: true,
      }),
    );
    followerSocket.close();
    ownerSocket.close();
  });

  it("repins only entries matching the library, path, and old commit", () => {
    const update = {
      entryId: "same-id",
      library: "choir",
      path: "original.cho",
      oldCommit: "a".repeat(40),
      newCommit: "b".repeat(40),
    };
    expect(
      applyPlanRefresh(
        [
          {
            id: "same-id",
            library: "choir",
            path: "replacement.cho",
            commit: update.oldCommit,
          },
        ],
        [update],
      ),
    ).toBeUndefined();
    expect(
      applyPlanRefresh(
        [
          {
            id: "same-id",
            library: "other",
            path: update.path,
            commit: update.oldCommit,
          },
        ],
        [update],
      ),
    ).toBeUndefined();
    expect(
      applyPlanRefresh(
        [
          {
            id: "same-id",
            library: update.library,
            path: update.path,
            commit: update.newCommit,
          },
        ],
        [update],
      ),
    ).toBeUndefined();
    expect(
      applyPlanRefresh(
        [
          {
            id: "same-id",
            library: update.library,
            path: update.path,
            commit: update.oldCommit,
          },
        ],
        [update],
      ),
    ).toEqual([
      {
        id: "same-id",
        library: update.library,
        path: update.path,
        commit: update.newCommit,
      },
    ]);
  });

  it("refreshes changed plan pins after API saves and retains unchanged or deleted pins", async () => {
    const libraryPath = await createLibrary();
    await writeFile(join(libraryPath, "unchanged.cho"), "{title: Unchanged}\n");
    await writeFile(join(libraryPath, "removed.cho"), "{title: Removed}\n");
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-plan-save-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const initialHead = await server.libraries.get("choir")!.head();
    const entries = [
      {
        id: "changed",
        library: "choir",
        path: "song.cho",
        commit: initialHead,
      },
      {
        id: "unchanged",
        library: "choir",
        path: "unchanged.cho",
        commit: initialHead,
      },
      {
        id: "removed",
        library: "choir",
        path: "removed.cho",
        commit: initialHead,
      },
    ];
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(JSON.stringify({ type: "create", plan: entries }));
    const room = String((await created).room);
    await joined;

    const updatedPlan = nextSocketMessage(socket, "plan");
    const updatedResponse = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": initialHead },
        body: "{title: Updated}\n",
      },
    );
    expect(updatedResponse.status).toBe(200);
    const updatedCommit = ((await updatedResponse.json()) as { commit: string })
      .commit;
    expect((await updatedPlan).plan).toMatchObject([
      { id: "changed", commit: updatedCommit },
      { id: "unchanged", commit: initialHead },
      { id: "removed", commit: initialHead },
    ]);

    const deleted = await fetch(
      `${baseUrl}/api/libraries/choir/files/removed.cho`,
      {
        method: "DELETE",
        headers: { "X-Base-Commit": updatedCommit },
      },
    );
    expect(deleted.status).toBe(200);
    const observer = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      observer.once("open", resolve);
      observer.once("error", reject);
    });
    const observerJoined = nextSocketMessage(observer, "joined");
    observer.send(JSON.stringify({ type: "join", room }));
    expect((await observerJoined).plan).toMatchObject([
      { id: "changed", commit: updatedCommit },
      { id: "unchanged", commit: initialHead },
      { id: "removed", commit: initialHead },
    ]);
    socket.close();
    observer.close();
  });

  it("returns a committed write when refreshing its live sessions fails", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-write-refresh-fails-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const editor = await grantServerAccess(server, baseUrl, "Editor");
    const library = server.libraries.get("choir")!;
    const baseCommit = await library.head();
    const socket = await connectBearerSocket(server.port, editor.token);
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(
      JSON.stringify({
        type: "create",
        plan: [
          {
            id: "song",
            library: "choir",
            path: "song.cho",
            commit: baseCommit,
          },
        ],
      }),
    );
    const room = String((await created).room);
    await joined;

    const snapshotPath = join(dataDir, "sessions", `${room}.json`);
    await rm(snapshotPath);
    await mkdir(snapshotPath);
    const refreshFailure = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const response = await requestWithHost(
      baseUrl,
      "/api/libraries/choir/files/song.cho",
      {
        Authorization: `Bearer ${editor.token}`,
        Host: `musicociel.test:${server.port}`,
        "X-Base-Commit": baseCommit,
      },
      "PUT",
      "{title: Updated}\n[C]Changed\n",
    );

    expect(response.status).toBe(200);
    expect((await response.json()).commit).not.toBe(baseCommit);
    expect((await library.readFile("song.cho")).toString()).toContain(
      "Changed",
    );
    await vi.waitFor(() => {
      expect(refreshFailure).toHaveBeenCalledWith(
        expect.stringContaining("Could not refresh live sessions"),
        expect.any(Error),
      );
    });

    await rm(snapshotPath, { recursive: true, force: true });
    socket.close();
  });

  it("rechecks edit access after an upload body is read", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-write-revoked-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const admin = await registerDevice(baseUrl, "Admin");
    const adminUrl = new URL(
      await server.createAccessLink(["admin", "edit", "createSessions"]),
    );
    const adminSecret = new URLSearchParams(adminUrl.hash.slice(1)).get("s");
    if (!adminSecret) throw new Error("Access URL did not contain a secret");
    expect(
      (await redeemAccessLink(baseUrl, admin.token, adminSecret)).status,
    ).toBe(200);
    const editor = await grantServerAccess(server, baseUrl, "Editor");
    const library = server.libraries.get("choir")!;
    const baseCommit = await library.head();
    const original = await library.readFile("song.cho");
    let upload!: ReturnType<typeof httpRequest>;
    const response = new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        upload = httpRequest(
          new URL("/api/libraries/choir/files/song.cho", baseUrl),
          {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${editor.token}`,
              Host: `musicociel.test:${server.port}`,
              "X-Base-Commit": baseCommit,
            },
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              body += chunk;
            });
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        upload.once("error", reject);
        upload.write("{title: Pending");
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    const revoked = await fetch(
      `${baseUrl}/api/auth/devices/${encodeURIComponent(editor.device.id)}/grants`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${admin.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          scope: "server",
          add: [],
          remove: ["admin", "edit", "createSessions", "display"],
        }),
      },
    );
    expect(revoked.status).toBe(204);
    upload.end("}\n[C]Pending\n");

    expect(await response).toMatchObject({
      status: 403,
      body: JSON.stringify({ error: "forbidden" }),
    });
    expect(await library.head()).toBe(baseCommit);
    expect(await library.readFile("song.cho")).toEqual(original);
  });

  it("rechecks edit access after a write waits for the repository lock", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-write-lock-revoked-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const admin = await registerDevice(baseUrl, "Admin");
    const adminUrl = new URL(await server.createAccessLink(["admin"]));
    const adminSecret = new URLSearchParams(adminUrl.hash.slice(1)).get("s")!;
    expect(
      (await redeemAccessLink(baseUrl, admin.token, adminSecret)).status,
    ).toBe(200);
    const editor = await registerDevice(baseUrl, "Editor");
    const editUrl = new URL(await server.createAccessLink(["edit"]));
    const editSecret = new URLSearchParams(editUrl.hash.slice(1)).get("s");
    if (!editSecret) throw new Error("Access URL did not contain a secret");
    expect(
      (await redeemAccessLink(baseUrl, editor.token, editSecret)).status,
    ).toBe(200);

    const library = server.libraries.get("choir")!;
    const baseCommit = await library.head();
    const original = await library.readFile("song.cho");
    let releaseLock!: () => void;
    let announceLock!: () => void;
    const lockEntered = new Promise<void>((resolve) => {
      announceLock = resolve;
    });
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const lockHolder = library.commitChanges(
      [{ path: "lock-holder.cho", content: "held" }],
      {
        message: "Hold repository lock",
        author: { name: "Test", email: "test@localhost" },
      },
      {
        beforeCommit: async () => {
          announceLock();
          await lockGate;
        },
      },
    );
    await lockEntered;

    let announceWrite!: () => void;
    const writeWaiting = new Promise<void>((resolve) => {
      announceWrite = resolve;
    });
    const originalCommit = library.commitChanges.bind(library);
    vi.spyOn(library, "commitChanges").mockImplementation(
      (changes, options, commitOptions) => {
        if (changes.some(({ path }) => path === "song.cho")) announceWrite();
        return originalCommit(changes, options, commitOptions);
      },
    );
    const write = requestWithHost(
      baseUrl,
      "/api/libraries/choir/files/song.cho",
      {
        Authorization: `Bearer ${editor.token}`,
        Host: `musicociel.test:${server.port}`,
        "X-Base-Commit": baseCommit,
      },
      "PUT",
      "{title: Revoked}\n",
    );
    await writeWaiting;
    const revoked = await fetch(
      `${baseUrl}/api/auth/devices/${editor.device.id}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${admin.token}` } },
    );
    expect(revoked.status).toBe(204);
    releaseLock();
    await lockHolder;

    expect(await write).toMatchObject({ status: 403 });
    expect(await library.readFile("song.cho")).toEqual(original);
  });

  it("refreshes live plans after an external Git commit", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-plan-external-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    await new Promise<void>((resolve) => setTimeout(resolve, 2200));
    const initialHead = await server.libraries.get("choir")!.head();
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(
      JSON.stringify({
        type: "create",
        plan: [
          {
            id: "song",
            library: "choir",
            path: "song.cho",
            commit: initialHead,
          },
        ],
      }),
    );
    await created;
    await joined;
    const changedPlan = nextSocketMessage(socket, "plan");

    await writeFile(
      join(libraryPath, "song.cho"),
      "{title: External change}\n",
    );
    execFileSync("git", ["-C", libraryPath, "add", "song.cho"]);
    execFileSync("git", [
      "-C",
      libraryPath,
      "-c",
      "user.name=External editor",
      "-c",
      "user.email=external@example.test",
      "commit",
      "-m",
      "External song update",
    ]);
    const externalHead = execFileSync(
      "git",
      ["-C", libraryPath, "rev-parse", "HEAD"],
      {
        encoding: "utf8",
      },
    ).trim();
    expect((await changedPlan).plan).toMatchObject([
      { id: "song", commit: externalHead },
    ]);
    socket.close();
  });

  it("repins restored sessions to the library head during startup", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-plan-restart-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const owner = await grantServerAccess(server, baseUrl, "Session owner");
    const initialHead = await server.libraries.get("choir")!.head();
    const socket = await connectBearerSocket(server.port, owner.token);
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(
      JSON.stringify({
        type: "create",
        plan: [
          {
            id: "song",
            library: "choir",
            path: "song.cho",
            commit: initialHead,
          },
        ],
      }),
    );
    const room = String((await created).room);
    await joined;
    socket.close();

    runningServers.splice(runningServers.indexOf(server), 1);
    await server.close();
    await writeFile(
      join(libraryPath, "song.cho"),
      "{title: Restart update}\n[C]Updated\n",
    );
    execFileSync("git", ["-C", libraryPath, "add", "song.cho"]);
    execFileSync("git", [
      "-C",
      libraryPath,
      "-c",
      "user.name=External editor",
      "-c",
      "user.email=external@example.test",
      "commit",
      "-m",
      "Update while server is stopped",
    ]);
    const currentHead = execFileSync(
      "git",
      ["-C", libraryPath, "rev-parse", "HEAD"],
      { encoding: "utf8" },
    ).trim();

    const restarted = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(restarted);
    const observer = await connectBearerSocket(restarted.port, owner.token);
    const rejoined = nextSocketMessage(observer, "joined");
    observer.send(JSON.stringify({ type: "join", room }));
    expect((await rejoined).plan).toMatchObject([
      { id: "song", commit: currentHead },
    ]);
    observer.close();
  });

  it("keeps current songs when stale slide entries leave the plan", async () => {
    const libraryPath = await createLibrary();
    await writeFile(
      join(libraryPath, "song.cho"),
      '{title: Test Song}\n{start_of_verse label="Verse 1"}\n[C]First\n{end_of_verse}\n{start_of_verse label="Verse 2"}\n[G]Second\n{end_of_verse}\n',
    );
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-live-state-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const libraries = (await (
      await fetch(`http://127.0.0.1:${server.port}/api/libraries`)
    ).json()) as Array<{ head: string }>;
    const one = {
      id: "one",
      library: "choir",
      path: "song.cho",
      commit: libraries[0]!.head,
    };
    const two = { ...one, id: "two" };
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const next = (type: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${type}`)),
          3000,
        );
        const listener = (data: WebSocket.RawData) => {
          const message = JSON.parse(data.toString()) as Record<
            string,
            unknown
          >;
          if (message.type !== type) return;
          clearTimeout(timer);
          socket.off("message", listener);
          resolve(message);
        };
        socket.on("message", listener);
      });

    const createdMessage = next("created");
    const joinedMessage = next("joined");
    socket.send(JSON.stringify({ type: "create", plan: [one, two] }));
    const created = await createdMessage;
    await joinedMessage;
    const room = created.room as string;

    const invalidState = next("error");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "missing" },
      }),
    );
    expect(await invalidState).toMatchObject({ code: "invalid_state" });

    const clampedSlide = next("state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "one", slide: { entry: "one", section: 2 } },
      }),
    );
    expect((await clampedSlide).state).toEqual({
      entry: "one",
      slide: { entry: "one", section: 1 },
    });

    const firstState = next("state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "one", slide: { entry: "one", section: 0 } },
      }),
    );
    expect((await firstState).state).toEqual({
      entry: "one",
      slide: { entry: "one", section: 0 },
    });

    const slideMoved = next("state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { slide: { entry: "one", section: 1 } },
      }),
    );
    expect((await slideMoved).state).toEqual({
      entry: "one",
      slide: { entry: "one", section: 1 },
    });

    const movedState = next("state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "two" },
      }),
    );
    expect((await movedState).state).toEqual({
      entry: "two",
      slide: { entry: "one", section: 1 },
    });

    const planSet = next("plan");
    const stateKept = next("state");
    socket.send(
      JSON.stringify({
        type: "setPlan",
        room,
        baseVersion: 1,
        entries: [two],
      }),
    );
    await planSet;
    expect((await stateKept).state).toEqual({ entry: "two" });

    const staleSlide = next("state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { slide: { entry: "removed-song", section: 0 } },
      }),
    );
    expect((await staleSlide).state).toEqual({ entry: "two" });
    socket.close();
  });

  it("remaps the live slide by source line when the session line limit changes", async () => {
    const libraryPath = await createLibrary();
    await writeFile(
      join(libraryPath, "long.cho"),
      [
        "{title: Beacon Road}",
        '{start_of_verse label="Refrain"}',
        ...Array.from({ length: 12 }, (_, index) => `Beacon line ${index + 1}`),
        "{end_of_verse}",
      ].join("\n"),
    );
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-session-line-limit-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const library = server.libraries.get("choir")!;
    const owner = await grantServerAccess(server, baseUrl, "Line limit leader");
    const socket = await connectBearerSocket(server.port, owner.token);
    const entry = {
      id: "long-song",
      library: "choir",
      path: "long.cho",
      commit: await library.head(),
    };
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(JSON.stringify({ type: "create", plan: [entry] }));
    const room = String((await created).room);
    await joined;

    const initialState = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: entry.id, slide: { entry: entry.id, section: 2 } },
      }),
    );
    expect((await initialState).state).toEqual({
      entry: entry.id,
      slide: { entry: entry.id, section: 2 },
    });

    const smallerChunks = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({ type: "patchState", room, patch: { maxSlideLines: 2 } }),
    );
    expect((await smallerChunks).state).toEqual({
      entry: entry.id,
      slide: { entry: entry.id, section: 4 },
      maxSlideLines: 2,
    });

    const oneSection = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({ type: "patchState", room, patch: { maxSlideLines: 0 } }),
    );
    expect((await oneSection).state).toEqual({
      entry: entry.id,
      slide: { entry: entry.id, section: 0 },
      maxSlideLines: 0,
    });
    socket.close();
  });

  it("remaps a non-live slide when the session line limit changes", async () => {
    const libraryPath = await createLibrary();
    await writeFile(
      join(libraryPath, "long.cho"),
      [
        "{title: Beacon Road}",
        '{start_of_verse label="Refrain"}',
        ...Array.from({ length: 12 }, (_, index) => `Beacon line ${index + 1}`),
        "{end_of_verse}",
      ].join("\n"),
    );
    await writeFile(join(libraryPath, "other.cho"), "{title: Other}\nOther\n");
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-session-non-live-line-limit-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const library = server.libraries.get("choir")!;
    const owner = await grantServerAccess(
      server,
      baseUrl,
      "Non-live line limit leader",
    );
    const socket = await connectBearerSocket(server.port, owner.token);
    const entryA = {
      id: "song-a",
      library: "choir",
      path: "long.cho",
      commit: await library.head(),
    };
    const entryB = {
      id: "song-b",
      library: "choir",
      path: "other.cho",
      commit: entryA.commit,
    };
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(JSON.stringify({ type: "create", plan: [entryA, entryB] }));
    const room = String((await created).room);
    await joined;

    const liveA = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: {
          entry: entryA.id,
          slide: { entry: entryA.id, section: 2 },
        },
      }),
    );
    expect((await liveA).state).toEqual({
      entry: entryA.id,
      slide: { entry: entryA.id, section: 2 },
    });

    const liveB = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({ type: "patchState", room, patch: { entry: entryB.id } }),
    );
    expect((await liveB).state).toEqual({
      entry: entryB.id,
      slide: { entry: entryA.id, section: 2 },
    });

    const remappedA = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { maxSlideLines: 2 },
      }),
    );
    expect((await remappedA).state).toEqual({
      entry: entryB.id,
      slide: { entry: entryA.id, section: 4 },
      maxSlideLines: 2,
    });

    const returnedToA = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({ type: "patchState", room, patch: { entry: entryA.id } }),
    );
    expect((await returnedToA).state).toEqual({
      entry: entryA.id,
      slide: { entry: entryA.id, section: 4 },
      maxSlideLines: 2,
    });
    socket.close();
  });

  it("allows a setSong-only principal to set the live slide", async () => {
    const libraryPath = await createLibrary();
    await writeFile(
      join(libraryPath, "song.cho"),
      '{title: Test Song}\n{start_of_verse label="Verse 1"}\n[C]First\n{end_of_verse}\n{start_of_verse label="Verse 2"}\n[G]Second\n{end_of_verse}\n',
    );
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-session-set-song-slide-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const owner = await grantServerAccess(server, baseUrl, "Song leader owner");
    const entry = {
      id: "song",
      library: "choir",
      path: "song.cho",
      commit: await server.libraries.get("choir")!.head(),
    };
    const ownerSocket = await connectBearerSocket(server.port, owner.token);
    const created = nextSocketMessage(ownerSocket, "created");
    const joined = nextSocketMessage(ownerSocket, "joined");
    ownerSocket.send(JSON.stringify({ type: "create", plan: [entry] }));
    const room = String((await created).room);
    await joined;

    const linkResponse = await fetch(`${baseUrl}/api/auth/links`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        Host: "musicociel.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        grants: [{ scope: `session:${room}`, rights: ["setSong"] }],
        label: "Song leader",
      }),
    });
    expect(linkResponse.status).toBe(201);
    const { secret } = (await linkResponse.json()) as { secret: string };
    const follower = await registerDevice(baseUrl, "Song leader");
    expect(
      (await redeemAccessLink(baseUrl, follower.token, secret)).status,
    ).toBe(200);
    const followerSocket = await connectBearerSocket(
      server.port,
      follower.token,
    );
    const followerJoined = nextSocketMessage(followerSocket, "joined");
    followerSocket.send(JSON.stringify({ type: "join", room }));
    await followerJoined;

    const slideUpdated = nextSocketMessage(followerSocket, "state");
    followerSocket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: entry.id, slide: { entry: entry.id, section: 1 } },
      }),
    );
    expect((await slideUpdated).state).toEqual({
      entry: entry.id,
      slide: { entry: entry.id, section: 1 },
    });
    followerSocket.close();
    ownerSocket.close();
  });

  it("requires editPlan to change the session line limit", async () => {
    const libraryPath = await createLibrary();
    await writeFile(join(libraryPath, "song.cho"), "[C]Beacon\n");
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-session-line-limit-rights-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const owner = await grantServerAccess(server, baseUrl, "Rights leader");
    const library = server.libraries.get("choir")!;
    const entry = {
      id: "song",
      library: "choir",
      path: "song.cho",
      commit: await library.head(),
    };
    const ownerSocket = await connectBearerSocket(server.port, owner.token);
    const created = nextSocketMessage(ownerSocket, "created");
    const joined = nextSocketMessage(ownerSocket, "joined");
    ownerSocket.send(JSON.stringify({ type: "create", plan: [entry] }));
    const room = String((await created).room);
    await joined;

    const linkResponse = await fetch(`${baseUrl}/api/auth/links`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        Host: "musicociel.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        grants: [{ scope: `session:${room}`, rights: ["view", "setSlide"] }],
        label: "Slides only",
      }),
    });
    expect(linkResponse.status).toBe(201);
    const { secret } = (await linkResponse.json()) as { secret: string };
    const follower = await registerDevice(baseUrl, "Slides-only follower");
    expect(
      (await redeemAccessLink(baseUrl, follower.token, secret)).status,
    ).toBe(200);
    const followerSocket = await connectBearerSocket(
      server.port,
      follower.token,
    );
    const followerJoined = nextSocketMessage(followerSocket, "joined");
    followerSocket.send(JSON.stringify({ type: "join", room }));
    await followerJoined;

    const denied = nextSocketMessage(followerSocket, "error");
    followerSocket.send(
      JSON.stringify({ type: "patchState", room, patch: { maxSlideLines: 0 } }),
    );
    expect(await denied).toMatchObject({ code: "forbidden" });
    followerSocket.close();
    ownerSocket.close();
  });

  it("keeps the session line limit when its live plan entry is removed", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-session-line-limit-no-live-song-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const library = server.libraries.get("choir")!;
    const owner = await grantServerAccess(
      server,
      baseUrl,
      "No live line limit leader",
    );
    const socket = await connectBearerSocket(server.port, owner.token);
    const entry = {
      id: "song",
      library: "choir",
      path: "song.cho",
      commit: await library.head(),
    };
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(JSON.stringify({ type: "create", plan: [entry] }));
    const room = String((await created).room);
    await joined;

    const initialState = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: entry.id, maxSlideLines: 3 },
      }),
    );
    expect((await initialState).state).toEqual({
      entry: entry.id,
      maxSlideLines: 3,
    });

    const planUpdated = nextSocketMessage(socket, "plan");
    const stateKept = nextSocketMessage(socket, "state");
    socket.send(
      JSON.stringify({
        type: "setPlan",
        room,
        baseVersion: 1,
        entries: [],
      }),
    );
    await planUpdated;
    expect((await stateKept).state).toEqual({ maxSlideLines: 3 });

    const invalidState = nextSocketMessage(
      socket,
      "error",
      (message) => message.code === "invalid_state",
    );
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: entry.id, maxSlideLines: 3 },
      }),
    );
    expect(await invalidState).toMatchObject({ code: "invalid_state" });

    const observer = await connectBearerSocket(server.port, owner.token);
    const observed = nextSocketMessage(observer, "joined");
    observer.send(JSON.stringify({ type: "join", room }));
    expect((await observed).state).toEqual({ maxSlideLines: 3 });
    socket.close();
    observer.close();
  });

  it("serves OpenSong files as plain text and validates section counts", async () => {
    const libraryPath = await createLibrary();
    const xml = `<song><title>Quiet Beacon</title><author>Rina Vale</author>
<lyrics>[V1]
.G       D
We carry light across the inlet
[C]
.C        G
The water answers in a hush
</lyrics></song>`;
    await writeFile(join(libraryPath, "quiet.opensong"), xml);
    await writeFile(join(libraryPath, "quiet.xml"), xml);
    await writeFile(join(libraryPath, "quiet"), xml);
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-opensong-live-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    for (const path of ["quiet.opensong", "quiet.xml"]) {
      const response = await fetch(
        `${baseUrl}/api/libraries/choir/files/${path}`,
      );
      expect(response.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(
      (await fetch(`${baseUrl}/api/libraries/choir/files/quiet`)).headers.get(
        "content-type",
      ),
    ).toBe("text/plain; charset=utf-8");

    const libraryHead = (await (
      await fetch(`${baseUrl}/api/libraries`)
    ).json()) as Array<{ head: string }>;
    const entry = {
      id: "opensong",
      library: "choir",
      path: "quiet.opensong",
      commit: libraryHead[0]!.head,
    };
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const next = (type: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${type}`)),
          3000,
        );
        const listener = (data: WebSocket.RawData) => {
          const message = JSON.parse(data.toString()) as Record<
            string,
            unknown
          >;
          if (message.type !== type) return;
          clearTimeout(timer);
          socket.off("message", listener);
          resolve(message);
        };
        socket.on("message", listener);
      });
    const createdMessage = next("created");
    const joinedMessage = next("joined");
    socket.send(JSON.stringify({ type: "create", plan: [entry] }));
    const created = await createdMessage;
    await joinedMessage;
    const room = created.room as string;

    const clampedSection = next("state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: {
          entry: entry.id,
          slide: { entry: entry.id, section: 20 },
        },
      }),
    );
    expect((await clampedSection).state).toEqual({
      entry: entry.id,
      slide: { entry: entry.id, section: 1 },
    });
    const lastSection = next("state");
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: {
          entry: entry.id,
          slide: { entry: entry.id, section: 1 },
        },
      }),
    );
    expect((await lastSection).state).toEqual({
      entry: entry.id,
      slide: { entry: entry.id, section: 1 },
    });

    const malformedState = next("state");
    const malformedUpdate = await fetch(
      `${baseUrl}/api/libraries/choir/files/quiet.opensong`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": entry.commit },
        body: "<song><lyrics>unfinished",
      },
    );
    expect(malformedUpdate.status).toBe(200);
    expect((await malformedState).state).toEqual({ entry: entry.id });
    socket.close();
  });

  it("clamps a current slide after a live song edit removes sections", async () => {
    const libraryPath = await createLibrary();
    await writeFile(
      join(libraryPath, "song.cho"),
      '{title: Test Song}\n{start_of_verse label="Verse 1"}\nOne\n{end_of_verse}\n{start_of_verse label="Verse 2"}\nTwo\n{end_of_verse}\n{start_of_verse label="Verse 3"}\nThree\n{end_of_verse}\n{start_of_verse label="Verse 4"}\nFour\n{end_of_verse}\n',
    );
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-slide-edit-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const library = server.libraries.get("choir")!;
    const initialHead = await library.head();
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(
      JSON.stringify({
        type: "create",
        plan: [
          {
            id: "one",
            library: "choir",
            path: "song.cho",
            commit: initialHead,
          },
        ],
      }),
    );
    const room = String((await created).room);
    await joined;

    const initialState = nextSocketMessage(
      socket,
      "state",
      (message) =>
        (message.state as { slide?: { section?: number } })?.slide?.section ===
        3,
    );
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "one", slide: { entry: "one", section: 3 } },
      }),
    );
    expect((await initialState).state).toEqual({
      entry: "one",
      slide: { entry: "one", section: 3 },
    });

    const updatedPlan = nextSocketMessage(socket, "plan");
    const clampedState = nextSocketMessage(
      socket,
      "state",
      (message) =>
        (message.state as { slide?: { section?: number } })?.slide?.section ===
        1,
    );
    const updated = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": initialHead },
        body: '{title: Test Song}\n{start_of_verse label="Verse 1"}\nOne\n{end_of_verse}\n{start_of_verse label="Verse 2"}\nTwo\n{end_of_verse}\n',
      },
    );
    expect(updated.status).toBe(200);
    const newCommit = ((await updated.json()) as { commit: string }).commit;

    expect((await updatedPlan).plan).toMatchObject([
      { id: "one", commit: newCommit },
    ]);
    expect((await clampedState).state).toEqual({
      entry: "one",
      slide: { entry: "one", section: 1 },
    });

    const emptiedPlan = nextSocketMessage(socket, "plan");
    const droppedSlide = nextSocketMessage(
      socket,
      "state",
      (message) =>
        JSON.stringify(message.state) === JSON.stringify({ entry: "one" }),
    );
    const emptied = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": newCommit },
        body: "{title: Empty Song}\n",
      },
    );
    expect(emptied.status).toBe(200);
    const emptyCommit = ((await emptied.json()) as { commit: string }).commit;
    expect((await emptiedPlan).plan).toMatchObject([
      { id: "one", commit: emptyCommit },
    ]);
    expect((await droppedSlide).state).toEqual({ entry: "one" });
    socket.close();
  });

  it("clamps a selected entry's existing slide before validating the state", async () => {
    const libraryPath = await createLibrary();
    await writeFile(
      join(libraryPath, "other.cho"),
      '{title: Other}\n{start_of_verse label="Verse 1"}\nOne\n{end_of_verse}\n{start_of_verse label="Verse 2"}\nTwo\n{end_of_verse}\n',
    );
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-slide-selection-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const library = server.libraries.get("choir")!;
    const head = await library.head();
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const created = nextSocketMessage(socket, "created");
    const joined = nextSocketMessage(socket, "joined");
    socket.send(
      JSON.stringify({
        type: "create",
        plan: [
          { id: "one", library: "choir", path: "song.cho", commit: head },
          { id: "two", library: "choir", path: "other.cho", commit: head },
        ],
      }),
    );
    const room = String((await created).room);
    await joined;

    const staleSlide = nextSocketMessage(
      socket,
      "state",
      (message) =>
        (message.state as { slide?: { section?: number } })?.slide?.section ===
        3,
    );
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "one", slide: { entry: "two", section: 3 } },
      }),
    );
    expect((await staleSlide).state).toEqual({
      entry: "one",
      slide: { entry: "two", section: 3 },
    });

    const clampedSlide = nextSocketMessage(
      socket,
      "state",
      (message) =>
        (message.state as { slide?: { section?: number } })?.slide?.section ===
        1,
    );
    socket.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "two" },
      }),
    );
    expect((await clampedSlide).state).toEqual({
      entry: "two",
      slide: { entry: "two", section: 1 },
    });
    socket.close();
  });

  it("rejects cross-origin mutations and WebSocket upgrades", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-origin-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const libraries = (await (
      await fetch(`${baseUrl}/api/libraries`)
    ).json()) as Array<{ head: string }>;

    const crossOriginPost = await fetch(`${baseUrl}/api/auth/device`, {
      method: "POST",
      headers: {
        Origin: "http://attacker.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Test device" }),
    });
    expect(crossOriginPost.status).toBe(403);
    const originlessPost = await fetch(`${baseUrl}/api/auth/device`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test device" }),
    });
    expect(originlessPost.status).toBe(201);

    const crossOriginPut = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: {
          Origin: "http://attacker.example",
          "X-Base-Commit": libraries[0]!.head,
        },
        body: "blocked",
      },
    );
    expect(crossOriginPut.status).toBe(403);
    const originlessPut = await fetch(
      `${baseUrl}/api/libraries/choir/files/song.cho`,
      {
        method: "PUT",
        headers: { "X-Base-Commit": libraries[0]!.head },
        body: "allowed",
      },
    );
    expect(originlessPut.status).toBe(200);

    const crossOriginSocket = new WebSocket(
      `ws://127.0.0.1:${server.port}/ws`,
      { origin: "http://attacker.example" },
    );
    crossOriginSocket.on("error", () => {});
    const rejectedStatus = await new Promise<number>((resolve, reject) => {
      crossOriginSocket.once("open", () =>
        reject(new Error("Cross-origin WebSocket upgrade was accepted")),
      );
      crossOriginSocket.once("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode);
      });
    });
    expect(rejectedStatus).toBe(403);

    const originlessSocket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      originlessSocket.once("open", resolve);
      originlessSocket.once("error", reject);
    });
    originlessSocket.close();
  });

  it("does not trust a loopback request with a non-loopback Host", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-rebinding-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const requestWithHost = (method: string, path: string, body?: string) =>
      new Promise<{ statusCode: number | undefined; body: string }>(
        (resolve, reject) => {
          const request = httpRequest(
            {
              hostname: "127.0.0.1",
              port: server.port,
              method,
              path,
              headers: {
                host: "evil.example:8080",
                origin: "http://evil.example:8080",
              },
            },
            (response) => {
              let responseBody = "";
              response.setEncoding("utf8");
              response.on("data", (chunk: string) => {
                responseBody += chunk;
              });
              response.on("end", () =>
                resolve({
                  statusCode: response.statusCode,
                  body: responseBody,
                }),
              );
            },
          );
          request.on("error", reject);
          request.end(body);
        },
      );

    const config = await requestWithHost("GET", "/api/config");
    expect(JSON.parse(config.body)).toMatchObject({
      superuser: false,
      canManageAccess: false,
      rights: { server: [], libraries: { choir: ["view"] } },
    });
    const response = await requestWithHost(
      "PUT",
      "/api/libraries/choir/files/song.cho",
      "untrusted",
    );
    expect(response.statusCode).toBe(403);
  });

  it("refuses writes to new and existing ignored paths", async () => {
    const libraryPath = await createLibrary();
    await writeFile(join(libraryPath, ".gitignore"), "*.tmp\n");
    await writeFile(join(libraryPath, "a.tmp"), "original");
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-ignored-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);

    const newFileResponse = await fetch(
      `http://127.0.0.1:${server.port}/api/libraries/choir/files/new.tmp`,
      { method: "PUT", body: "new content" },
    );
    expect(newFileResponse.status).toBe(409);
    expect(await newFileResponse.json()).toEqual({ error: "ignored" });
    await expect(readFile(join(libraryPath, "new.tmp"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const existingFileResponse = await fetch(
      `http://127.0.0.1:${server.port}/api/libraries/choir/files/a.tmp`,
      { method: "PUT", body: "replacement" },
    );
    expect(existingFileResponse.status).toBe(409);
    expect(await existingFileResponse.json()).toEqual({ error: "ignored" });
    expect(await readFile(join(libraryPath, "a.tmp"), "utf8")).toBe("original");

    const deleteResponse = await fetch(
      `http://127.0.0.1:${server.port}/api/libraries/choir/files/a.tmp`,
      { method: "DELETE" },
    );
    expect(deleteResponse.status).toBe(409);
    expect(await deleteResponse.json()).toEqual({ error: "ignored" });
    expect(await readFile(join(libraryPath, "a.tmp"), "utf8")).toBe("original");
  });

  it("refuses writes inside a configured in-tree Git hooks directory", async () => {
    const libraryPath = await createLibrary();
    const hooksPath = join(libraryPath, "hooks");
    await mkdir(hooksPath);
    await writeFile(join(hooksPath, "tracked"), "tracked hook directory");
    await openWorkingCopy(libraryPath, { init: true });
    execFileSync("git", [
      "-C",
      libraryPath,
      "config",
      "core.hooksPath",
      "hooks",
    ]);

    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-protected-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);

    const response = await fetch(
      `http://127.0.0.1:${server.port}/api/libraries/choir/files/hooks/pre-commit`,
      { method: "PUT", body: "blocked hook" },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "protected" });
    await expect(readFile(join(hooksPath, "pre-commit"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
  });

  it("rejects PUT and DELETE requests for directory paths", async () => {
    const libraryPath = await createLibrary();
    const folder = join(libraryPath, "folder");
    await mkdir(folder);
    await writeFile(join(folder, "song.cho"), "nested song");
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-directory-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const url = `http://127.0.0.1:${server.port}/api/libraries/choir/files/folder`;

    for (const method of ["PUT", "DELETE"]) {
      const response = await fetch(url, {
        method,
        ...(method === "PUT" ? { body: "replacement" } : {}),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "is_directory" });
    }
    expect(await readFile(join(folder, "song.cho"), "utf8")).toBe(
      "nested song",
    );
  });

  it("authorizes named display listing, assignment, takeover, and mode", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-displays-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const jsonHeaders = { "Content-Type": "application/json" };
    const deviceRequest = (
      path: string,
      token: string,
      method = "GET",
      payload?: unknown,
    ) =>
      requestWithHost(
        baseUrl,
        path,
        {
          host: "musicociel.test",
          authorization: `Bearer ${token}`,
          ...(payload === undefined
            ? {}
            : { "Content-Type": "application/json" }),
        },
        method,
        payload === undefined ? undefined : JSON.stringify(payload),
      );
    const admin = await registerDevice(baseUrl, "Display admin");
    const adminLinkUrl = new URL(
      await server.createAccessLink(["admin", "createSessions"]),
    );
    const adminSecret = new URLSearchParams(adminLinkUrl.hash.slice(1)).get(
      "s",
    );
    expect(adminSecret).toBeTruthy();
    expect(
      (await redeemAccessLink(baseUrl, admin.token, adminSecret!)).status,
    ).toBe(200);
    // server:admin does not automatically make the device a named display
    const adminDisplayState = await deviceRequest(
      "/api/displays/me",
      admin.token,
    );
    expect(adminDisplayState.status).toBe(200);
    expect(await adminDisplayState.json()).toMatchObject({ display: false });
    const adminAuthHeaders = {
      ...jsonHeaders,
      Authorization: `Bearer ${admin.token}`,
    };
    const grant = async (device: string, scope: string, rights: string[]) => {
      const current = await fetch(
        `${baseUrl}/api/auth/grants?scope=${encodeURIComponent(scope)}`,
        { headers: { Authorization: `Bearer ${admin.token}` } },
      );
      const grants = (await current.json()) as Array<{
        device?: { id: string };
        rights: string[];
      }>;
      const previous =
        grants.find((item) => item.device?.id === device)?.rights ?? [];
      return fetch(
        `${baseUrl}/api/auth/devices/${encodeURIComponent(device)}/grants`,
        {
          method: "PATCH",
          headers: adminAuthHeaders,
          body: JSON.stringify({
            scope,
            add: rights.filter((right) => !previous.includes(right)),
            remove: previous.filter((right) => !rights.includes(right)),
          }),
        },
      );
    };
    const createRoom = async (
      socket: WebSocket,
      title: string,
    ): Promise<string> => {
      const created = nextSocketMessage(socket, "created");
      const joined = nextSocketMessage(socket, "joined");
      socket.send(JSON.stringify({ type: "create", plan: [], title }));
      const room = String((await created).room);
      await joined;
      return room;
    };
    const adminSocket = await connectBearerSocket(server.port, admin.token);
    const firstRoom = await createRoom(adminSocket, "First room");
    const secondRoom = await createRoom(adminSocket, "Second room");

    const display = await registerDevice(baseUrl, "Hall display");
    const displayScope = `display:${display.device.id}`;
    expect((await grant(display.device.id, "server", ["display"])).status).toBe(
      204,
    );
    expect((await grant(display.device.id, displayScope, ["use"])).status).toBe(
      204,
    );
    const selectedMode = await deviceRequest(
      "/api/displays/me",
      display.token,
      "PATCH",
      { mode: "obs" },
    );
    expect(selectedMode.status).toBe(200);

    const noUse = await registerDevice(baseUrl, "No use");
    expect(
      (await grant(noUse.device.id, `session:${firstRoom}`, ["admin"])).status,
    ).toBe(204);
    const noUseAssignment = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      noUse.token,
      "PUT",
      { room: firstRoom },
    );
    expect(noUseAssignment.status).toBe(403);
    expect(
      await (await deviceRequest("/api/displays", noUse.token)).json(),
    ).toEqual([]);

    const noShare = await registerDevice(baseUrl, "No share");
    expect((await grant(noShare.device.id, displayScope, ["use"])).status).toBe(
      204,
    );
    const noShareAssignment = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      noShare.token,
      "PUT",
      { room: firstRoom },
    );
    expect(noShareAssignment.status).toBe(403);

    const assigner = await registerDevice(baseUrl, "First room sharer");
    expect(
      (await grant(assigner.device.id, displayScope, ["use"])).status,
    ).toBe(204);
    expect(
      (await grant(assigner.device.id, `session:${firstRoom}`, ["admin"]))
        .status,
    ).toBe(204);
    const firstAssignment = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      assigner.token,
      "PUT",
      { room: firstRoom },
    );
    expect(firstAssignment.status).toBe(200);

    const secondSharer = await registerDevice(baseUrl, "Second room sharer");
    expect(
      (await grant(secondSharer.device.id, displayScope, ["use"])).status,
    ).toBe(204);
    expect(
      (await grant(secondSharer.device.id, `session:${secondRoom}`, ["admin"]))
        .status,
    ).toBe(204);
    const deniedDisplayScopeLink = await deviceRequest(
      "/api/auth/links",
      secondSharer.token,
      "POST",
      {
        grants: [{ scope: displayScope, rights: ["use"] }],
        label: "Not an admin",
      },
    );
    expect(deniedDisplayScopeLink.status).toBe(403);
    const refusedTakeover = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      secondSharer.token,
      "PUT",
      { room: secondRoom },
    );
    expect(refusedTakeover.status).toBe(403);
    expect(await refusedTakeover.json()).toEqual({ error: "display_busy" });
    // Unlabelled display uses its verification code, never its self-chosen name
    const unlabelledDisplays = (await (
      await deviceRequest("/api/displays", secondSharer.token)
    ).json()) as Array<{
      id: string;
      name: string;
      mode: string;
      busy: boolean;
    }>;
    expect(unlabelledDisplays).toHaveLength(1);
    expect(unlabelledDisplays[0]).toMatchObject({
      id: display.device.id,
      mode: "obs",
      busy: true,
    });
    expect(unlabelledDisplays[0]!.name).toMatch(/^[0-9A-F]{4}-[0-9A-F]{2}$/);

    // Once admin sets a trusted label, the display uses that trusted label
    const labeledDisplay = await deviceRequest(
      `/api/auth/devices/${encodeURIComponent(display.device.id)}`,
      admin.token,
      "PATCH",
      { label: "Hall display" },
    );
    expect(labeledDisplay.status).toBe(200);
    expect(
      await (await deviceRequest("/api/displays", secondSharer.token)).json(),
    ).toEqual([
      { id: display.device.id, name: "Hall display", mode: "obs", busy: true },
    ]);

    const adminTakeover = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      admin.token,
      "PUT",
      { room: secondRoom },
    );
    expect(adminTakeover.status).toBe(200);
    const displayState = (await (
      await deviceRequest("/api/displays/me", display.token)
    ).json()) as { display: boolean; mode: string; room?: string };
    expect(displayState).toMatchObject({
      display: true,
      mode: "obs",
      room: secondRoom,
    });
    const displayGrants = (await (
      await deviceRequest("/api/auth/device", display.token)
    ).json()) as { grants: Array<{ scope: string; rights: string[] }> };
    expect(displayGrants.grants).toContainEqual({
      scope: `session:${secondRoom}`,
      rights: ["view"],
    });
    const ended = nextSocketMessage(adminSocket, "ended");
    adminSocket.send(JSON.stringify({ type: "end", room: secondRoom }));
    await ended;
    await expect
      .poll(async () => {
        const saved = JSON.parse(
          await readFile(join(dataDir, "displays.json"), "utf8"),
        ) as { assignments: Record<string, string> };
        return saved.assignments[display.device.id];
      })
      .toBeUndefined();

    const thirdRoom = await createRoom(adminSocket, "Third room");
    const thirdAssignment = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      admin.token,
      "PUT",
      { room: thirdRoom },
    );
    expect(thirdAssignment.status).toBe(200);
    expect(
      (await grant(secondSharer.device.id, `session:${thirdRoom}`, ["admin"]))
        .status,
    ).toBe(204);
    const refusedClear = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      noShare.token,
      "PUT",
      { room: null },
    );
    expect(refusedClear.status).toBe(403);
    const clear = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      secondSharer.token,
      "PUT",
      { room: null },
    );
    expect(clear.status).toBe(200);
    const reassignedForRevocation = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      admin.token,
      "PUT",
      { room: thirdRoom },
    );
    expect(reassignedForRevocation.status).toBe(200);
    expect((await grant(display.device.id, "server", ["edit"])).status).toBe(
      204,
    );
    await expect
      .poll(async () => {
        const saved = JSON.parse(
          await readFile(join(dataDir, "displays.json"), "utf8"),
        ) as { assignments: Record<string, string> };
        return saved.assignments[display.device.id];
      })
      .toBeUndefined();

    expect((await grant(display.device.id, "server", ["display"])).status).toBe(
      204,
    );
    const fourthRoom = await createRoom(adminSocket, "Fourth room");
    const fourthAssignment = await deviceRequest(
      `/api/displays/${encodeURIComponent(display.device.id)}`,
      admin.token,
      "PUT",
      { room: fourthRoom },
    );
    expect(fourthAssignment.status).toBe(200);
    const revokedDisplay = await fetch(
      `${baseUrl}/api/auth/devices/${encodeURIComponent(display.device.id)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${admin.token}` },
      },
    );
    expect(revokedDisplay.status).toBe(204);
    await expect
      .poll(async () => {
        const saved = JSON.parse(
          await readFile(join(dataDir, "displays.json"), "utf8"),
        ) as { assignments: Record<string, string> };
        return saved.assignments[display.device.id];
      })
      .toBeUndefined();
    adminSocket.close();
  });

  it("closes HTTP after live persistence fails and retries live close", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-close-failure-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
      admins: ["anonymous"],
    });
    runningServers.push(server);
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const created = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for room creation")),
        3000,
      );
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString()) as {
          type: string;
        };
        if (message.type === "created") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    socket.send(JSON.stringify({ type: "create", plan: [] }));
    await created;
    const socketClosed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );

    const sessions = join(dataDir, "sessions");
    const backup = join(dataDir, "sessions-backup");
    await rename(sessions, backup);
    await writeFile(sessions, "blocked");
    await expect(server.close()).rejects.toMatchObject({ code: "ENOTDIR" });
    await socketClosed;
    await expect(
      fetch(`http://127.0.0.1:${server.port}/server.json`),
    ).rejects.toThrow();

    await rm(sessions);
    await rename(backup, sessions);
    await server.close();
  });
});
