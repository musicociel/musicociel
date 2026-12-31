import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createAccountStore, createAuth } from "@musicociel/auth/server";
import { createMusicocielAuthPolicy } from "../src/protocol/rights.js";
import { createGitAdminStore } from "../src/server/admin-store.js";
import { startServer } from "../src/server/start.js";
import { primaryPeer, writeCookieSecret } from "./peer-config.js";

function nextMessage(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 5_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMessage);
      reject(new Error("Timed out waiting for WebSocket message"));
    }, timeoutMs);
    function onMessage(raw: Buffer) {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(msg);
      }
    }
    ws.on("message", onMessage);
  });
}

function openWs(url: string, cookie: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, ["musicociel"], {
      headers: { Cookie: cookie },
    });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

describe("Cross-server live relay & HMAC-signed failover snapshots", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  /** A data directory whose accounts have one admin. */
  async function makeAdminDir(): Promise<string> {
    const dir = await makeDir("musicociel-primary-");
    const store = await createGitAdminStore(dir);
    const accounts = await createAccountStore(join(dir, "auth"), {
      store,
    });
    const admin = await accounts.createUser({
      username: "admin",
      password: "password123",
    });
    const auth = await createAuth({
      dataDir: dir,
      store,
      policy: createMusicocielAuthPolicy(),
    });
    await auth.grantSystem(`user:${admin.id}`, "server", ["admin"]);
    await auth.flush();
    return dir;
  }

  async function loginCookie(url: string): Promise<string> {
    const login = await fetch(`${url}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "password123" }),
    });
    return login.headers.get("set-cookie")!.split(";")[0]!;
  }

  it("relays live room state across primary and local, and rehydrates rooms from signed snapshots on failover", async () => {
    const cookieSecretFile = await writeCookieSecret(
      await makeDir("musicociel-secrets-"),
    );
    const peerToken = randomBytes(24).toString("hex");
    const standbyToken = randomBytes(24).toString("hex");

    const primaryDir = await makeDir("musicociel-live-primary-");
    const localDir = await makeDir("musicociel-live-local-");
    const standbyDir = await makeDir("musicociel-live-standby-");

    const primaryAdminStore = await createGitAdminStore(primaryDir);
    const primaryAccounts = await createAccountStore(join(primaryDir, "auth"), {
      store: primaryAdminStore,
    });
    const admin = await primaryAccounts.createUser({
      username: "admin",
      password: "password123",
      name: "Admin",
    });
    const primaryAuth = await createAuth({
      dataDir: primaryDir,
      store: primaryAdminStore,
      policy: createMusicocielAuthPolicy(),
    });
    await primaryAuth.grantSystem(`user:${admin.id}`, "server", ["admin"]);
    await primaryAuth.flush();

    const primary = await startServer({
      dataDir: primaryDir,
      port: 0,
      host: "127.0.0.1",
      cookieSecretFile,
      peer: primaryPeer({
        "venue-booth": peerToken,
        "standby-box": standbyToken,
      }),
    });
    const primaryUrl = `http://127.0.0.1:${String(primary.port)}`;

    let local: Awaited<ReturnType<typeof startServer>> | undefined;
    let standby: Awaited<ReturnType<typeof startServer>> | undefined;
    const sockets: WebSocket[] = [];
    try {
      const loginRes = await fetch(`${primaryUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "password123" }),
      });
      const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

      const createLib = await fetch(`${primaryUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "songs", public: false }),
      });
      const { id: libraryId } = (await createLib.json()) as { id: string };
      const putSong = await fetch(
        `${primaryUrl}/api/libraries/${libraryId}/files/grace.cho`,
        {
          method: "PUT",
          headers: { "Content-Type": "text/plain", Cookie: cookie },
          body: "{title: Amazing Grace}\n\n[G]Amazing grace\n\n[G]Twas grace that taught\n",
        },
      );
      const { commit } = (await putSong.json()) as { commit: string };

      local = await startServer({
        dataDir: localDir,
        port: 0,
        host: "127.0.0.1",
        cookieSecretFile,
        peer: {
          role: "local",
          id: "venue-booth",
          primaryUrl,
          token: peerToken,
          syncIntervalSec: 300,
        },
      });
      await local.syncPeerNow?.();

      // Give outbound /api/peer/live WebSocket a brief moment to connect.
      await new Promise((r) => setTimeout(r, 150));

      // An access change on either server reaches the other without waiting for the sync interval.
      const localUrl = `http://127.0.0.1:${String(local.port)}`;
      for (const [from, to, name] of [
        [primaryUrl, localUrl, "Primary band"],
        [localUrl, primaryUrl, "Venue band"],
      ] as const) {
        const created = await fetch(`${from}/api/auth/groups`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ name }),
        });
        expect(created.ok).toBe(true);
        await expect
          .poll(
            async () =>
              (
                await fetch(`${to}/api/auth/groups`, {
                  headers: { Cookie: cookie },
                })
              ).text(),
            { timeout: 8000 },
          )
          .toContain(name);
      }

      // Leader creates a live room on primary.
      const leaderWs = await openWs(
        `ws://127.0.0.1:${String(primary.port)}/ws`,
        cookie,
      );
      sockets.push(leaderWs);

      const plan = [
        {
          id: "e1",
          library: libraryId,
          path: "grace.cho",
          commit,
          title: "Amazing Grace",
        },
      ];
      const joinedPromise = nextMessage(leaderWs, (m) => m.type === "joined");
      leaderWs.send(
        JSON.stringify({
          type: "create",
          plan,
          state: { entry: "e1", slide: { entry: "e1", section: 0 } },
        }),
      );
      const leaderJoined = await joinedPromise;
      const roomId = String(leaderJoined.room);
      const joinedParts = leaderJoined.snapshot as Record<string, string>;
      expect(Object.keys(joinedParts)).toEqual(["plan", "state"]);

      // Wait briefly for relay to mirror room creation onto local.
      await new Promise((r) => setTimeout(r, 100));

      // Follower connects directly to LOCAL and joins the room created on PRIMARY!
      const followerWs = await openWs(
        `ws://127.0.0.1:${String(local.port)}/ws`,
        cookie,
      );
      sockets.push(followerWs);

      const followerJoinedPromise = nextMessage(
        followerWs,
        (m) => m.type === "joined",
      );
      followerWs.send(JSON.stringify({ type: "join", room: roomId }));
      const followerJoined = await followerJoinedPromise;
      expect(followerJoined.room).toBe(roomId);

      // Leader advances slide on PRIMARY -> follower on LOCAL receives live state update!
      const followerStatePromise = nextMessage(
        followerWs,
        (m) => m.type === "state",
      );
      const leaderStatePromise = nextMessage(
        leaderWs,
        (m) => m.type === "state",
      );
      leaderWs.send(
        JSON.stringify({
          type: "patchState",
          room: roomId,
          patch: { entry: "e1", slide: { entry: "e1", section: 1 } },
        }),
      );
      const [leaderState, followerState] = await Promise.all([
        leaderStatePromise,
        followerStatePromise,
      ]);
      expect(followerState.state).toMatchObject({
        entry: "e1",
        slide: { entry: "e1", section: 1 },
      });
      const stateParts = leaderState.snapshot as Record<string, string>;
      expect(Object.keys(stateParts)).toEqual(["state"]);
      const signedSnapshot = { ...joinedParts, ...stateParts };

      // A standby that has the accounts but not the room, which it may have
      // received while connected, must reopen it from the client's signed parts.
      const standbyOptions: Parameters<typeof startServer>[0] = {
        dataDir: standbyDir,
        port: 0,
        host: "127.0.0.1",
        cookieSecretFile,
        peer: {
          role: "local",
          id: "standby-box",
          primaryUrl,
          token: standbyToken,
          syncIntervalSec: 300,
        },
      };
      standby = await startServer(standbyOptions);
      await standby.syncPeerNow?.();
      await primary.close();
      await standby.close();
      await rm(join(standbyDir, "sessions"), { recursive: true });
      standby = await startServer(standbyOptions);

      // Reconnect to standby with a TAMPERED snapshot -> rejected with not_found.
      const standbyWs = await openWs(
        `ws://127.0.0.1:${String(standby.port)}/ws`,
        cookie,
      );
      sockets.push(standbyWs);

      const errPromise = nextMessage(standbyWs, (m) => m.type === "error");
      standbyWs.send(
        JSON.stringify({
          type: "join",
          room: roomId,
          snapshot: {
            ...signedSnapshot,
            plan: `${signedSnapshot.plan!}tampered`,
          },
        }),
      );
      const errMsg = await errPromise;
      expect(errMsg.code).toBe("not_found");

      // Reconnect with the valid HMAC-signed snapshot -> room rehydrates seamlessly!
      const rehydratedPromise = nextMessage(
        standbyWs,
        (m) => m.type === "joined",
      );
      standbyWs.send(
        JSON.stringify({
          type: "join",
          room: roomId,
          snapshot: signedSnapshot,
        }),
      );
      const rehydrated = await rehydratedPromise;
      expect(rehydrated.room).toBe(roomId);
      expect(rehydrated.state).toMatchObject({
        entry: "e1",
        slide: { entry: "e1", section: 1 },
      });
    } finally {
      for (const ws of sockets) ws.terminate();
      if (standby) await standby.close();
      if (local) await local.close();
      await primary.close().catch(() => undefined);
    }
  });

  it("sends an edit made on any server to the others right away", async () => {
    const cookieSecretFile = await writeCookieSecret(
      await makeDir("musicociel-secrets-"),
    );
    const tokens = { booth: "booth-token", hall: "hall-token" };
    const common = { port: 0, host: "127.0.0.1", cookieSecretFile };
    const primaryDir = await makeAdminDir();
    const primary = await startServer({
      ...common,
      dataDir: primaryDir,
      peer: primaryPeer(tokens),
    });
    const servers = [primary];
    const primaryUrl = `http://127.0.0.1:${String(primary.port)}`;
    const urls = [primaryUrl];
    try {
      const Cookie = await loginCookie(primaryUrl);
      const createLib = await fetch(`${primaryUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie },
        body: JSON.stringify({ name: "songs", public: false }),
      });
      const { id: libraryId } = (await createLib.json()) as { id: string };
      for (const [id, token] of Object.entries(tokens)) {
        const venue = await startServer({
          ...common,
          dataDir: await makeDir(`musicociel-${id}-`),
          peer: { role: "local", id, primaryUrl, token, syncIntervalSec: 3600 },
        });
        servers.push(venue);
        urls.push(`http://127.0.0.1:${String(venue.port)}`);
        expect((await venue.syncPeerNow?.())?.connected).toBe(true);
      }
      const song = (url: string) =>
        `${url}/api/libraries/${libraryId}/files/a.cho`;
      for (const [index, from] of urls.entries()) {
        const body = `{title: Edit ${String(index)}}\n`;
        const put = await fetch(song(from), {
          method: "PUT",
          headers: { "Content-Type": "text/plain", Cookie },
          body,
        });
        expect(put.status).toBe(200);
        for (const to of urls)
          await expect
            .poll(
              async () =>
                (await fetch(song(to), { headers: { Cookie } })).text(),
              { timeout: 5000 },
            )
            .toContain(body.trim());
      }
    } finally {
      for (const server of servers.reverse()) await server.close();
    }
  });

  it("sends signed copies to devices only when peers are configured", async () => {
    const signedParts = async (peer?: ReturnType<typeof primaryPeer>) => {
      const server = await startServer({
        dataDir: await makeAdminDir(),
        port: 0,
        host: "127.0.0.1",
        ...(peer ? { peer } : {}),
      });
      const origin = `127.0.0.1:${String(server.port)}`;
      const ws = await openWs(
        `ws://${origin}/ws`,
        await loginCookie(`http://${origin}`),
      );
      try {
        const joined = nextMessage(ws, (msg) => msg.type === "joined");
        ws.send(JSON.stringify({ type: "create", plan: [] }));
        return (await joined).snapshot;
      } finally {
        ws.terminate();
        await server.close();
      }
    };
    expect(await signedParts()).toBeUndefined();
    expect(await signedParts(primaryPeer({}))).toBeUndefined();
    expect(await signedParts(primaryPeer({ booth: "secret" }))).toBeDefined();
  });

  it("passes a venue's rooms on to the other venues when it reconnects", async () => {
    const primary = await startServer({
      dataDir: await makeDir("musicociel-primary-"),
      port: 0,
      host: "127.0.0.1",
      peer: primaryPeer({ booth: "booth-token", hall: "hall-token" }),
    });
    const sockets: WebSocket[] = [];
    const connect = async (token: string) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${String(primary.port)}/api/peer/live`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      sockets.push(ws);
      await nextMessage(ws, (msg) => msg.type === "hello");
      return ws;
    };
    try {
      const hall = await connect("hall-token");
      const booth = await connect("booth-token");
      const relayed = nextMessage(hall, (msg) => msg.type === "room_snapshot");
      const now = Date.now();
      const room = {
        id: "offline-room",
        created: now,
        plan: [],
        planVersion: 1,
        state: null,
        lastActivity: now,
      };
      const invalid = [
        null,
        { ...room, id: "bad-plan", plan: {} },
        { ...room, id: "bad-state", state: { entry: 1 } },
        { ...room, id: "bad-version", planVersion: "9" },
        { ...room, id: "bad-activity", lastActivity: null },
      ];
      booth.send(
        JSON.stringify({
          type: "hello",
          origin: "hall",
          rooms: [...invalid, room],
        }),
      );
      expect(await relayed).toMatchObject({
        origin: "booth",
        snapshot: { id: room.id },
      });

      // The hall ended it while disconnected: neither the primary nor the booth keeps it.
      const ended = nextMessage(booth, (msg) => msg.type === "room_ended");
      hall.send(
        JSON.stringify({
          type: "hello",
          origin: "hall",
          rooms: [],
          ended: { [room.id]: now },
        }),
      );
      expect(await ended).toMatchObject({ roomId: room.id, endedAt: now });
      const late = new WebSocket(
        `ws://127.0.0.1:${String(primary.port)}/api/peer/live`,
        { headers: { Authorization: "Bearer hall-token" } },
      );
      sockets.push(late);
      expect(
        await nextMessage(late, (msg) => msg.type === "hello"),
      ).toMatchObject({ rooms: [], ended: { [room.id]: now } });
    } finally {
      for (const ws of sockets) ws.terminate();
      await primary.close();
    }
  });

  it("refuses the relay from outside allowedIps or without the token", async () => {
    const connect = async (allowedIps: string[], token: string) => {
      const dataDir = await mkdtemp(join(tmpdir(), "musicociel-live-ip-"));
      tempDirs.push(dataDir);
      const primary = await startServer({
        dataDir,
        port: 0,
        host: "127.0.0.1",
        peer: primaryPeer({ booth: "secret" }, allowedIps),
      });
      const ws = new WebSocket(
        `ws://127.0.0.1:${String(primary.port)}/api/peer/live`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      try {
        return await new Promise<string>((resolve) => {
          ws.once("open", () => resolve("open"));
          ws.once("error", (error) => resolve(error.message));
        });
      } finally {
        ws.terminate();
        await primary.close();
      }
    };
    expect(await connect(["127.0.0.1"], "secret")).toBe("open");
    expect(await connect(["127.0.0.1"], "wrong")).toContain("401");
    expect(await connect(["10.8.0.2"], "secret")).toContain("403");
  });
});
