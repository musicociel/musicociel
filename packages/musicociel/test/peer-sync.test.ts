import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createAccountStore, createAuth } from "@musicociel/auth/server";
import { createMusicocielAuthPolicy } from "../src/protocol/rights.js";
import { createGitAdminStore } from "../src/server/admin-store.js";
import { sanitizePeerError, validatePrimaryUrl } from "../src/server/peer.js";
import { startServer } from "../src/server/start.js";

const exec = promisify(execFile);

describe("Peer smart-HTTP Git sync & local-peer auth guard", () => {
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

  it("syncs _admin and libraries bidirectionally, isolates conflicts, guards permanent auth writes, and propagates revocations", async () => {
    const sharedSecret = randomBytes(32).toString("hex");
    const peerToken = randomBytes(24).toString("hex");
    process.env.MUSICOCIEL_COOKIE_SECRET = sharedSecret;

    const primaryDir = await makeDir("musicociel-primary-");
    const localDir = await makeDir("musicociel-local-");

    // Seed an admin account in primary's _admin repo.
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
    try {
      // Log in on primary to get a stateless session cookie.
      const loginRes = await fetch(`${primaryUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "password123" }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

      // Create a managed library & initial song on primary.
      const createLibRes = await fetch(`${primaryUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "songs", public: false }),
      });
      expect(createLibRes.status).toBe(201);

      const putSongRes = await fetch(
        `${primaryUrl}/api/libraries/songs/files/grace.cho`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            content: "{title: Amazing Grace}\nAmazing grace, how sweet\n",
          }),
        },
      );
      expect(putSongRes.status).toBe(200);

      // Boot local peer pointing to primary.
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
      const localUrl = `http://127.0.0.1:${String(local.port)}`;

      const bootStatus = await local.syncPeerNow?.();
      expect(bootStatus?.connected).toBe(true);

      // Same cookie minted on primary authenticates transparently on local!
      const localRead = await fetch(
        `${localUrl}/api/libraries/songs/files/grace.cho`,
        { headers: { Cookie: cookie } },
      );
      expect(localRead.status).toBe(200);
      expect(await localRead.text()).toContain("Amazing grace");

      // Local rejects permanent auth/admin writes with 503 primary_required.
      const blockedGroup = await fetch(`${localUrl}/api/auth/groups`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "Band" }),
      });
      expect(blockedGroup.status).toBe(503);
      expect(await blockedGroup.json()).toMatchObject({
        error: "primary_required",
      });

      const blockedLib = await fetch(`${localUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "extra", public: false }),
      });
      expect(blockedLib.status).toBe(503);

      // Ephemeral local Guest Pass Links remain writable on local and survive _admin syncs!
      const localPassRes = await fetch(`${localUrl}/api/auth/passes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          label: "Venue Guests",
          grants: [{ scope: "library:songs", roles: ["viewer"] }],
        }),
      });
      expect(localPassRes.status).toBe(201);

      // Edit song on local and push back to primary.
      const localEdit = await fetch(
        `${localUrl}/api/libraries/songs/files/grace.cho`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            content: "{title: Amazing Grace}\nAmazing grace, local edit\n",
          }),
        },
      );
      expect(localEdit.status).toBe(200);

      await local.syncPeerNow?.();
      const primaryReadAfterPush = await fetch(
        `${primaryUrl}/api/libraries/songs/files/grace.cho`,
        { headers: { Cookie: cookie } },
      );
      expect(await primaryReadAfterPush.text()).toContain("local edit");

      // Create a true same-file conflict: edit the same line on both primary and local directly via WorkingCopy.
      const primaryLib = primary.libraries.get("songs");
      const localLib = local.libraries.get("songs");
      expect(primaryLib).toBeDefined();
      expect(localLib).toBeDefined();
      if (!primaryLib || !localLib) return;

      await primaryLib.commitChanges(
        [
          {
            path: "grace.cho",
            content: "{title: Amazing Grace}\nPrimary version line\n",
          },
        ],
        {
          message: "Primary edit",
          author: { name: "Primary", email: "p@test" },
        },
      );
      await localLib.commitChanges(
        [
          {
            path: "grace.cho",
            content: "{title: Amazing Grace}\nLocal conflicting line\n",
          },
        ],
        {
          message: "Local edit",
          author: { name: "Local", email: "l@test" },
        },
      );

      const conflictStatus = await local.syncPeerNow?.();
      expect(conflictStatus?.conflicts.length).toBe(1);
      const conflictBranch = conflictStatus?.conflicts[0]?.branch ?? "";
      expect(conflictBranch).toMatch(/^conflict\/venue-booth\//u);

      // Local main fast-forwarded to primary, and conflict branch exists on primary.
      const localAfterConflict = await fetch(
        `${localUrl}/api/libraries/songs/files/grace.cho`,
        { headers: { Cookie: cookie } },
      );
      expect(await localAfterConflict.text()).toContain("Primary version line");

      const { stdout: branches } = await exec(
        "git",
        ["branch", "--list", conflictBranch],
        { cwd: primaryLib.dir },
      );
      expect(branches.trim()).toContain(conflictBranch);

      // Password change on primary bumps sessionVersion -> propagates via _admin -> rejects old cookie on local!
      const pwRes = await fetch(
        `${primaryUrl}/api/auth/users/${encodeURIComponent(admin.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            password: "newpassword456",
          }),
        },
      );
      expect(pwRes.status).toBe(200);

      await local.syncPeerNow?.();
      const rejectedOnLocal = await fetch(
        `${localUrl}/api/libraries/songs/files/grace.cho`,
        { headers: { Cookie: cookie } },
      );
      expect(rejectedOnLocal.status).toBe(404);
    } finally {
      if (local) await local.close();
      await primary.close();
    }
  });

  it("redacts peer tokens in errors and rejects cleartext non-loopback primaryUrl", () => {
    expect(
      sanitizePeerError(
        new Error("git failed with Authorization: Bearer supersecret123"),
        "supersecret123",
      ),
    ).not.toContain("supersecret123");
    expect(() =>
      validatePrimaryUrl("http://primary.songs.example.org"),
    ).toThrow(/https:\/\//u);
    expect(validatePrimaryUrl("https://primary.songs.example.org/")).toBe(
      "https://primary.songs.example.org",
    );
    expect(validatePrimaryUrl("http://127.0.0.1:8080/")).toBe(
      "http://127.0.0.1:8080",
    );
  });
});
