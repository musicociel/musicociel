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
  const originalCookieSecret = process.env.MUSICOCIEL_COOKIE_SECRET;

  afterEach(async () => {
    if (originalCookieSecret === undefined) {
      delete process.env.MUSICOCIEL_COOKIE_SECRET;
    } else {
      process.env.MUSICOCIEL_COOKIE_SECRET = originalCookieSecret;
    }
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

  it("relays live room state across primary and local, and rehydrates rooms from signed snapshots on failover", async () => {
    process.env.MUSICOCIEL_COOKIE_SECRET = randomBytes(32).toString("hex");
    const peerToken = randomBytes(24).toString("hex");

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
      peer: { role: "primary", id: "vps-primary", token: peerToken },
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

      await fetch(`${primaryUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "songs", public: false }),
      });
      const putSong = await fetch(
        `${primaryUrl}/api/libraries/songs/files/grace.cho`,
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

      // Leader creates a live room on primary.
      const leaderWs = await openWs(
        `ws://127.0.0.1:${String(primary.port)}/ws`,
        cookie,
      );
      sockets.push(leaderWs);

      const plan = [
        {
          id: "e1",
          library: "songs",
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
      expect(typeof leaderJoined.snapshot).toBe("string");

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
      const signedSnapshot = String(leaderState.snapshot);

      // Standby server (NEVER connected to live relay, only has synced _admin + shared secret)
      // simulates failover rehydration via the client's HMAC-signed snapshot!
      standby = await startServer({
        dataDir: standbyDir,
        port: 0,
        host: "127.0.0.1",
        peer: {
          role: "local",
          id: "standby-box",
          primaryUrl,
          token: peerToken,
          syncIntervalSec: 300,
        },
      });
      await standby.syncPeerNow?.();
      // Stop primary to simulate complete outage of primary!
      await primary.close();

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
          room: "nonexistent-room-id",
          snapshot: `${signedSnapshot}tampered`,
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
});
