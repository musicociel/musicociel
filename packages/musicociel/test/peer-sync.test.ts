import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createAccountStore, createAuth } from "@musicociel/auth/server";
import { createMusicocielAuthPolicy } from "../src/protocol/rights.js";
import { createGitAdminStore } from "../src/server/admin-store.js";
import { loadServerConfig } from "../src/server/config.js";
import {
  createPeerAuthenticator,
  sanitizePeerError,
  validatePrimaryUrl,
} from "../src/server/peer.js";
import { startServer } from "../src/server/start.js";
import { hashToken, primaryPeer, writeCookieSecret } from "./peer-config.js";

const exec = promisify(execFile);

describe("Two-way peer sync", () => {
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

  it("syncs admin and libraries bidirectionally, isolates conflicts, and propagates revocations", async () => {
    const peerToken = randomBytes(24).toString("hex");
    const cookieSecretFile = await writeCookieSecret(
      await makeDir("musicociel-secrets-"),
    );

    const primaryDir = await makeDir("musicociel-primary-");
    const localDir = await makeDir("musicociel-local-");

    // Seed an admin account in primary's admin repo.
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
      peer: primaryPeer({ "venue-booth": peerToken }),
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
      const localOptions: Parameters<typeof startServer>[0] = {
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
      };
      local = await startServer(localOptions);
      const localUrl = `http://127.0.0.1:${String(local.port)}`;
      expect(await local.getBootstrapUrl()).toBeUndefined();

      const bootStatus = await local.syncPeerNow?.();
      expect(bootStatus?.connected).toBe(true);

      // Same cookie minted on primary authenticates transparently on local!
      const localRead = await fetch(
        `${localUrl}/api/libraries/songs/files/grace.cho`,
        { headers: { Cookie: cookie } },
      );
      expect(localRead.status).toBe(200);
      expect(await localRead.text()).toContain("Amazing grace");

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

      // Edit the same line on both sides while disconnected: otherwise the first
      // edit could reach the venue before the second one.
      const primaryLib = primary.libraries.get("songs");
      const localLib = local.libraries.get("songs");
      expect(primaryLib).toBeDefined();
      expect(localLib).toBeDefined();
      if (!primaryLib || !localLib) return;

      await local.close();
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

      local = await startServer({ ...localOptions, port: local.port });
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

      // Password change on primary bumps sessionVersion -> propagates via admin -> rejects old cookie on local!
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

  it("merges account, library and settings changes made on both servers while disconnected", async () => {
    const cookieSecretFile = await writeCookieSecret(
      await makeDir("musicociel-secrets-"),
    );
    const token = randomBytes(24).toString("hex");
    const primaryDir = await makeDir("musicociel-primary-");
    const store = await createGitAdminStore(primaryDir);
    const accounts = await createAccountStore(join(primaryDir, "auth"), {
      store,
    });
    const admin = await accounts.createUser({
      username: "admin",
      password: "password123",
      name: "Admin",
    });
    const member = await accounts.createUser({
      username: "member",
      password: "password123",
      name: "Member",
    });
    const auth = await createAuth({
      dataDir: primaryDir,
      store,
      policy: createMusicocielAuthPolicy(),
    });
    await auth.grantSystem(`user:${admin.id}`, "server", ["admin"]);
    await auth.flush();

    const primary = await startServer({
      dataDir: primaryDir,
      port: 0,
      host: "127.0.0.1",
      cookieSecretFile,
      peer: primaryPeer({ booth: token }),
    });
    const primaryUrl = `http://127.0.0.1:${String(primary.port)}`;
    let local: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const offline = {
        dataDir: await makeDir("musicociel-local-"),
        port: 0,
        host: "127.0.0.1",
        cookieSecretFile,
      };
      const online = {
        ...offline,
        peer: {
          role: "local" as const,
          id: "booth",
          primaryUrl,
          token,
          syncIntervalSec: 300,
        },
      };
      local = await startServer(online);
      expect((await local.syncPeerNow?.())?.connected).toBe(true);
      await local.close();
      local = await startServer(offline);
      let localUrl = `http://127.0.0.1:${String(local.port)}`;

      const login = async (url: string, username: string) => {
        const res = await fetch(`${url}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password: "password123" }),
        });
        expect(res.status).toBe(200);
        return res.headers.get("set-cookie")?.split(";")[0] ?? "";
      };
      const cookie = await login(primaryUrl, "admin");
      const memberCookie = await login(localUrl, "member");
      const call = async (
        url: string,
        method: string,
        path: string,
        body?: unknown,
      ) => {
        const res = await fetch(`${url}/api/${path}`, {
          method,
          headers: { "Content-Type": "application/json", Cookie: cookie },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        expect(res.ok, `${method} ${path}: ${String(res.status)}`).toBe(true);
        return res;
      };
      const song = (name: string) => ({
        content: `{title: ${name}}\n${name}\n`,
      });

      for (const [url, side] of [
        [primaryUrl, "primary"],
        [localUrl, "venue"],
      ] as const) {
        await call(url, "POST", "auth/groups", { name: `${side} band` });
        await call(url, "POST", "libraries", { name: "songs", public: false });
        await call(url, "PUT", `libraries/songs/files/${side}.cho`, song(side));
      }
      await call(localUrl, "POST", "auth/passes", {
        label: "Venue guests",
        grants: [{ scope: "library:songs", roles: ["viewer"] }],
      });
      await call(primaryUrl, "PATCH", `auth/users/${member.id}`, {
        disabled: true,
      });
      await call(localUrl, "PATCH", `auth/users/${member.id}`, {
        name: "Renamed",
      });

      await local.close();
      local = await startServer(online);
      localUrl = `http://127.0.0.1:${String(local.port)}`;
      expect((await local.syncPeerNow?.())?.lastError).toBeUndefined();

      for (const [url, server] of [
        [primaryUrl, primary],
        [localUrl, local],
      ] as const) {
        const groups = await (await call(url, "GET", "auth/groups")).text();
        expect(groups).toContain("primary band");
        expect(groups).toContain("venue band");
        expect([...server.libraries.keys()].sort()).toEqual([
          "songs",
          "songs-booth",
        ]);
        await call(url, "GET", "libraries/songs/files/primary.cho");
        await call(url, "GET", "libraries/songs-booth/files/venue.cho");
        const passes = await (await call(url, "GET", "auth/passes")).text();
        expect(passes).toContain("library:songs-booth");
        const users = await (await call(url, "GET", "auth/users")).text();
        expect(users).toContain("Renamed");
        const me = await fetch(`${url}/api/auth/me`, {
          headers: { Cookie: memberCookie },
        });
        expect(await me.text()).not.toContain(member.id);
      }

      // A library removed at the venue is also removed from the primary.
      await call(localUrl, "DELETE", "libraries/songs-booth");
      await local.syncPeerNow?.();
      expect([...primary.libraries.keys()]).toEqual(["songs"]);

      let syncing = true;
      void local.syncPeerNow?.().finally(() => {
        syncing = false;
      });
      await local.close();
      expect(syncing).toBe(false);
      local = undefined;
    } finally {
      if (local) await local.close();
      await primary.close();
    }
  });

  it("never syncs a library that is a subfolder of a larger repository", async () => {
    const token = randomBytes(24).toString("hex");
    const headers = { Authorization: `Bearer ${token}` };
    const makeRepo = async (sub: string) => {
      const repo = await makeDir("musicociel-monorepo-");
      await mkdir(join(repo, "songs"));
      await writeFile(join(repo, "private.txt"), "private");
      await writeFile(join(repo, "songs", "a.cho"), "{title: A}\n");
      await exec("git", ["init", "-q", "-b", "main"], { cwd: repo });
      await exec("git", ["add", "-A"], { cwd: repo });
      await exec(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "t"],
        { cwd: repo },
      );
      return join(repo, sub);
    };
    const primary = await startServer({
      dataDir: await makeDir("musicociel-primary-"),
      port: 0,
      host: "127.0.0.1",
      libraries: { nested: await makeRepo("songs"), whole: await makeRepo("") },
      peer: primaryPeer({ booth: token }),
    });
    const primaryUrl = `http://127.0.0.1:${String(primary.port)}`;
    let local: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const manifest = (await (
        await fetch(`${primaryUrl}/api/peer/manifest`, { headers })
      ).json()) as { libraries: { name: string }[] };
      expect(manifest.libraries.map(({ name }) => name)).toEqual(["whole"]);
      const refs = await fetch(
        `${primaryUrl}/api/peer/git/libraries/nested/-/info/refs?service=git-upload-pack`,
        { headers },
      );
      expect(refs.status).toBe(404);

      local = await startServer({
        dataDir: await makeDir("musicociel-local-"),
        port: 0,
        host: "127.0.0.1",
        libraries: { whole: await makeRepo("songs") },
        peer: { role: "local", id: "booth", primaryUrl, token },
      });
      expect((await local.syncPeerNow?.())?.lastError).toBeUndefined();
      const { stdout } = await exec("git", ["branch", "--list"], {
        cwd: primary.libraries.get("whole")!.dir,
      });
      expect(stdout.trim()).toBe("* main");
    } finally {
      await local?.close();
      await primary.close();
    }
  });

  it("does not sync songs into a folder that Git runs hooks from", async () => {
    const token = randomBytes(24).toString("hex");
    const author = { name: "t", email: "t@t" };
    const names = ["hooked", "songs"];
    const libraries = async () =>
      Object.fromEntries(
        await Promise.all(
          names.map(async (name) => [name, await makeDir("musicociel-cli-")]),
        ),
      ) as Record<string, string>;
    const primary = await startServer({
      dataDir: await makeDir("musicociel-primary-"),
      port: 0,
      host: "127.0.0.1",
      libraries: await libraries(),
      peer: primaryPeer({ booth: token }),
    });
    const localLibraries = await libraries();
    const local = await startServer({
      dataDir: await makeDir("musicociel-local-"),
      port: 0,
      host: "127.0.0.1",
      libraries: localLibraries,
      peer: {
        role: "local",
        id: "booth",
        primaryUrl: `http://127.0.0.1:${String(primary.port)}`,
        token,
      },
    });
    try {
      await exec("git", ["config", "core.hooksPath", "hooks"], {
        cwd: localLibraries.hooked!,
      });
      for (const name of names)
        await primary.libraries
          .get(name)!
          .commitChanges([{ path: "hooks/post-merge", content: "#!/bin/sh" }], {
            message: "Add",
            author,
          });
      const status = await local.syncPeerNow?.();
      expect(status).toMatchObject({
        connected: true,
        lastError: expect.stringMatching(/^hooked: .*hooks/u) as string,
      });
      const files = async (name: string) =>
        (await local.libraries.get(name)!.listFiles()).map(({ path }) => path);
      expect(await files("hooked")).toEqual([]);
      expect(await files("songs")).toEqual(["hooks/post-merge"]);
    } finally {
      await local.close();
      await primary.close();
    }
  });

  it("syncs a --lib library with a library of the same name created in the app", async () => {
    const token = randomBytes(24).toString("hex");
    const primaryDir = await makeDir("musicociel-primary-");
    const store = await createGitAdminStore(primaryDir);
    await store.commit(
      [
        {
          path: "libraries/songs.json",
          content: JSON.stringify({
            name: "songs",
            public: false,
            createdAt: "2026-01-01T00:00:00.000Z",
          }),
        },
      ],
      "Create library",
    );
    const primary = await startServer({
      dataDir: primaryDir,
      port: 0,
      host: "127.0.0.1",
      peer: primaryPeer({ booth: token }),
    });
    const songs = primary.libraries.get("songs")!;
    await songs.commitChanges([{ path: "primary.cho", content: "primary" }], {
      message: "Add",
      author: { name: "t", email: "t@t" },
    });
    // A sync started before the library was replaced must not reach the new one.
    for (const [createdAt, status] of [
      ["2026-01-01T00:00:00.000Z", 200],
      ["2025-01-01T00:00:00.000Z", 404],
    ] as const) {
      const refs = await fetch(
        `http://127.0.0.1:${String(primary.port)}/api/peer/git/libraries/songs/${encodeURIComponent(createdAt)}/info/refs?service=git-receive-pack`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      expect(refs.status).toBe(status);
    }
    const cliDir = await makeDir("musicociel-cli-");
    const git = (...args: string[]) =>
      exec("git", args, {
        cwd: cliDir,
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
        },
      });
    await git("init", "-q", "-b", "main");
    await git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Separate history",
    );
    const localConfig = {
      dataDir: await makeDir("musicociel-local-"),
      port: 0,
      host: "127.0.0.1",
      libraries: { songs: cliDir },
      peer: {
        role: "local" as const,
        id: "booth",
        primaryUrl: `http://127.0.0.1:${String(primary.port)}`,
        token,
      },
    };
    let local = await startServer(localConfig);
    try {
      await local.libraries
        .get("songs")!
        .commitChanges([{ path: "venue.cho", content: "venue" }], {
          message: "Add",
          author: { name: "t", email: "t@t" },
        });
      for (let start = 0; start < 2; start += 1) {
        const status = await local.syncPeerNow?.();
        expect(status?.connected).toBe(true);
        const files = await local.libraries.get("songs")!.listFiles();
        expect(files.map(({ path }) => path)).toContain("primary.cho");
        await local.close();
        local = await startServer(localConfig);
      }
      const files = await songs.listFiles();
      expect(files.map(({ path }) => path)).toContain("venue.cho");
    } finally {
      await local.close();
      await primary.close();
    }
  });

  it("refuses to create a library whose name a sync has just brought in", async () => {
    const dataDir = await makeDir("musicociel-local-");
    const store = await createGitAdminStore(dataDir);
    const accounts = await createAccountStore(join(dataDir, "auth"), { store });
    const admin = await accounts.createUser({
      username: "admin",
      password: "password123",
    });
    const auth = await createAuth({
      dataDir,
      store,
      policy: createMusicocielAuthPolicy(),
    });
    await auth.grantSystem(`user:${admin.id}`, "server", ["admin"]);
    await auth.flush();
    const server = await startServer({ dataDir, port: 0, host: "127.0.0.1" });
    try {
      const url = `http://127.0.0.1:${String(server.port)}/api`;
      const headers = { "Content-Type": "application/json" };
      const login = await fetch(`${url}/auth/login`, {
        method: "POST",
        headers,
        body: JSON.stringify({ username: "admin", password: "password123" }),
      });
      const Cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      const path = "libraries/songs.json";
      const content = JSON.stringify({
        name: "songs",
        public: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      await store.commit([{ path, content }], "Sync");
      const created = await fetch(`${url}/libraries`, {
        method: "POST",
        headers: { ...headers, Cookie },
        body: JSON.stringify({ name: "songs", public: false }),
      });
      expect(created.status).toBe(409);
      expect(await store.list("grants")).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("restricts peer endpoints to allowedIps without trusting forwarded addresses", async () => {
    const token = randomBytes(24).toString("hex");
    const manifestStatus = async (
      allowedIps: string[],
      headers: Record<string, string>,
    ) => {
      const primary = await startServer({
        dataDir: await makeDir("musicociel-primary-"),
        port: 0,
        host: "127.0.0.1",
        trustProxy: true,
        peer: primaryPeer({ booth: token }, allowedIps),
      });
      try {
        const base = `http://127.0.0.1:${String(primary.port)}/api/peer`;
        const git = await fetch(
          `${base}/git/admin/info/refs?service=git-upload-pack`,
          { headers },
        );
        const { status } = await fetch(`${base}/manifest`, { headers });
        expect(git.status).toBe(status);
        return status;
      } finally {
        await primary.close();
      }
    };
    const auth = { Authorization: `Bearer ${token}` };
    expect(await manifestStatus(["127.0.0.0/8"], auth)).toBe(200);
    expect(await manifestStatus(["127.0.0.0/8"], {})).toBe(401);
    expect(
      await manifestStatus(["10.8.0.2"], {
        ...auth,
        "X-Forwarded-For": "10.8.0.2",
      }),
    ).toBe(403);
  });

  it("matches allowedIps by address and range, and rejects invalid entries", () => {
    const authenticate = (allowedIps: string[], remoteAddress?: string) =>
      createPeerAuthenticator(primaryPeer({ booth: "t" }, allowedIps).peers!)({
        headers: { authorization: "Bearer t" },
        socket: { remoteAddress },
      } as unknown as IncomingMessage);
    expect(authenticate(["10.8.0.2"], "10.8.0.2")).toBe("booth");
    expect(authenticate(["10.8.0.2"], "::ffff:10.8.0.2")).toBe("booth");
    expect(authenticate(["fd00::/64"], "fd00::2")).toBe("booth");
    expect(authenticate(["10.8.0.0/24"], "10.8.1.2")).toBe(403);
    expect(authenticate(["10.8.0.2"], undefined)).toBe(403);
    expect(authenticate([], "10.8.0.2")).toBe(403);
    for (const entry of ["", "10.8.0.2/", "10.8.0.2/33", "vps", "::1/129"])
      expect(() => authenticate([entry])).toThrow(/allowedIps/);
  });

  it("identifies each venue by its own token", () => {
    const venues = primaryPeer({ booth: "t1", hall: "t2" }).peers!;
    const authenticate = createPeerAuthenticator(venues, "vps");
    const request = (authorization?: string) =>
      authenticate({
        headers: { authorization },
        socket: {},
      } as unknown as IncomingMessage);
    expect(request("Bearer t1")).toBe("booth");
    expect(request("Bearer t2")).toBe("hall");
    expect(request(`Bearer ${hashToken("t1")}`)).toBe(401);
    expect(request()).toBe(401);
    expect(() => createPeerAuthenticator(venues, "hall")).toThrow(/id/);
    expect(() =>
      createPeerAuthenticator(primaryPeer({ booth: "t", hall: "t" }).peers!),
    ).toThrow(/token/);
  });

  it("reads tokens, hashes and network settings from config.yml", async () => {
    const dataDir = await makeDir("musicociel-config-");
    const token = randomBytes(32).toString("hex");
    await writeFile(join(dataDir, "token"), token);
    await writeFile(join(dataDir, "token-newline"), `${token}\n`);
    await writeFile(join(dataDir, "booth.sha256"), hashToken(token));
    await writeFile(join(dataDir, "short"), "short");
    const load = async (peer: object) => {
      await writeFile(join(dataDir, "config.yml"), JSON.stringify({ peer }));
      return (await loadServerConfig(dataDir)).peer;
    };
    expect(
      await load({
        role: "local",
        primaryUrl: "http://10.8.0.1:8080",
        allowHttp: true,
        tokenFile: "token",
      }),
    ).toMatchObject({
      primaryUrl: "http://10.8.0.1:8080",
      allowHttp: true,
      token,
    });
    const venue = {
      id: "booth",
      tokenHashFile: "booth.sha256",
      allowedIps: ["10.8.0.2/32"],
    };
    expect(await load({ role: "primary", peers: [venue] })).toMatchObject({
      peers: [
        {
          id: "booth",
          tokenHash: hashToken(token),
          allowedIps: ["10.8.0.2/32"],
        },
      ],
    });
    for (const [peer, message] of [
      [{ role: "local", tokenFile: "short" }, /32 characters/],
      [{ role: "local", tokenFile: "token-newline" }, /newlines/],
      [{ role: "local", tokenFile: "missing" }, /ENOENT/],
      [{ role: "primary", peers: [{ id: "booth" }] }, /tokenHashFile/],
      [
        { role: "primary", peers: [{ ...venue, tokenHashFile: "short" }] },
        /SHA-256/,
      ],
      [
        { role: "primary", peers: [{ ...venue, allowedIps: "10.8.0.2" }] },
        /allowedIps/,
      ],
    ] as const)
      await expect(load(peer)).rejects.toThrow(message);
    expect(validatePrimaryUrl("http://10.8.0.1:8080", true)).toBe(
      "http://10.8.0.1:8080",
    );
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
