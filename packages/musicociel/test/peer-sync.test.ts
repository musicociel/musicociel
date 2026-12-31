import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createAccountStore, createAuth } from "@musicociel/auth/server";
import { formatLfsPointer, LFS_MEDIA_TYPE } from "@musicociel/git-lfs/server";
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
      const { id: libraryId } = (await createLibRes.json()) as { id: string };

      const putSongRes = await fetch(
        `${primaryUrl}/api/libraries/${libraryId}/files/grace.cho`,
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
        `${localUrl}/api/libraries/${libraryId}/files/grace.cho`,
        { headers: { Cookie: cookie } },
      );
      expect(localRead.status).toBe(200);
      expect(await localRead.text()).toContain("Amazing grace");

      // Edit song on local and push back to primary.
      const localEdit = await fetch(
        `${localUrl}/api/libraries/${libraryId}/files/grace.cho`,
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
        `${primaryUrl}/api/libraries/${libraryId}/files/grace.cho`,
        { headers: { Cookie: cookie } },
      );
      expect(await primaryReadAfterPush.text()).toContain("local edit");

      // Edit the same line on both sides while disconnected: otherwise the first
      // edit could reach the venue before the second one.
      const primaryLib = primary.libraries.get(libraryId);
      const localLib = local.libraries.get(libraryId);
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
        `${localUrl}/api/libraries/${libraryId}/files/grace.cho`,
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
        `${localUrl}/api/libraries/${libraryId}/files/grace.cho`,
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
    await auth.grantSystem(`user:${admin.id}`, "auth", ["localPassword"]);
    await auth.grantSystem(`user:${member.id}`, "auth", ["localPassword"]);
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

      const libraryIds = {} as Record<"primary" | "venue", string>;
      for (const [url, side] of [
        [primaryUrl, "primary"],
        [localUrl, "venue"],
      ] as const) {
        await call(url, "POST", "auth/groups", { name: `${side} band` });
        const created = await call(url, "POST", "libraries", {
          name: "songs",
          public: false,
        });
        libraryIds[side] = ((await created.json()) as { id: string }).id;
        await call(
          url,
          "PUT",
          `libraries/${libraryIds[side]}/files/${side}.cho`,
          song(side),
        );
      }
      await call(localUrl, "POST", "auth/passes", {
        label: "Venue guests",
        grants: [{ scope: `library:${libraryIds.venue}`, roles: ["viewer"] }],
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
        expect([...server.libraries.keys()].sort()).toEqual(
          [libraryIds.primary, libraryIds.venue].sort(),
        );
        await call(
          url,
          "GET",
          `libraries/${libraryIds.primary}/files/primary.cho`,
        );
        await call(url, "GET", `libraries/${libraryIds.venue}/files/venue.cho`);
        const passes = await (await call(url, "GET", "auth/passes")).text();
        expect(passes).toContain(`library:${libraryIds.venue}`);
        const users = await (await call(url, "GET", "auth/users")).text();
        expect(users).toContain("Renamed");
        const me = await fetch(`${url}/api/auth/me`, {
          headers: { Cookie: memberCookie },
        });
        expect(await me.text()).not.toContain(member.id);
      }

      // A library removed at the venue is also removed from the primary.
      await call(localUrl, "DELETE", `libraries/${libraryIds.venue}`);
      await local.syncPeerNow?.();
      expect([...primary.libraries.keys()]).toEqual([libraryIds.primary]);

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
        `${primaryUrl}/api/peer/git/libraries/nested/info/refs?service=git-upload-pack`,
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
            id: "songs",
            name: "songs",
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
    await auth.grantSystem(`user:${admin.id}`, "auth", ["localPassword"]);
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
      const path = "libraries/lib-synced.json";
      const content = JSON.stringify({
        id: "lib-synced",
        name: "songs",
      });
      await store.commit([{ path, content }], "Sync");
      const created = await fetch(`${url}/libraries`, {
        method: "POST",
        headers: { ...headers, Cookie },
        body: JSON.stringify({ name: "songs", public: false }),
      });
      expect(created.status).toBe(409);
      expect(await store.list("grants")).toHaveLength(2);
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

  it("syncs reachable LFS objects both ways across primary and venues, including history and publicUrl", async () => {
    const tokenA = randomBytes(24).toString("hex");
    const tokenB = randomBytes(24).toString("hex");
    const cookieSecretFile = await writeCookieSecret(
      await makeDir("musicociel-lfs-secrets-"),
    );
    const primaryDir = await makeDir("musicociel-lfs-primary-");
    const venueADir = await makeDir("musicociel-lfs-venue-a-");
    const venueBDir = await makeDir("musicociel-lfs-venue-b-");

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
      publicUrl: "https://songs.example.org",
      cookieSecretFile,
      peer: primaryPeer({ "venue-a": tokenA, "venue-b": tokenB }),
    });
    const primaryUrl = `http://127.0.0.1:${String(primary.port)}`;

    const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
    let pat = "";
    const uploadLfs = async (serverUrl: string, lib: string, bytes: Buffer) => {
      const oid = sha(bytes);
      const res = await fetch(
        `${serverUrl}/git/${lib}/info/lfs/objects/${oid}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${pat}`,
            "Content-Length": String(bytes.byteLength),
          },
          body: new Uint8Array(bytes),
        },
      );
      expect(res.status).toBe(200);
      return { oid, size: bytes.byteLength };
    };

    let venueA: Awaited<ReturnType<typeof startServer>> | undefined;
    let venueB: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const loginRes = await fetch(`${primaryUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "admin",
          password: "password123",
        }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

      const makeLibraryPublic = async (name: string) => {
        const response = await fetch(`${primaryUrl}/api/auth/grants`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            subject: "anonymous",
            scope: `library:${name}`,
            roles: ["viewer"],
            level: "admin",
          }),
        });
        expect(response.status).toBe(200);
      };
      const createLib = await fetch(`${primaryUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "audio", public: true }),
      });
      expect(createLib.status).toBe(201);
      const { id: audioId } = (await createLib.json()) as { id: string };

      const patRes = await fetch(`${primaryUrl}/api/auth/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          label: "lfs-test",
          scopes: [
            { scope: `library:${audioId}`, rights: ["git_pull", "git_push"] },
          ],
        }),
      });
      expect(patRes.status).toBe(201);
      pat = ((await patRes.json()) as { token: string }).token;
      await makeLibraryPublic(audioId);

      // Commit v1 LFS object, then replace it with v2 on primary.
      const v1Bytes = Buffer.from("audio-version-1-bytes");
      const v1Ptr = await uploadLfs(primaryUrl, audioId, v1Bytes);
      const putV1 = await fetch(
        `${primaryUrl}/api/libraries/${audioId}/files/track.opus`,
        {
          method: "PUT",
          headers: { Cookie: cookie },
          body: formatLfsPointer(v1Ptr),
        },
      );
      expect(putV1.status).toBe(200);
      const v1Commit = ((await putV1.json()) as { commit: string }).commit;

      const v2Bytes = Buffer.from("audio-version-2-replacement");
      const v2Ptr = await uploadLfs(primaryUrl, audioId, v2Bytes);
      const putV2 = await fetch(
        `${primaryUrl}/api/libraries/${audioId}/files/track.opus`,
        {
          method: "PUT",
          headers: { Cookie: cookie },
          body: formatLfsPointer(v2Ptr),
        },
      );
      expect(putV2.status).toBe(200);

      venueA = await startServer({
        dataDir: venueADir,
        port: 0,
        host: "127.0.0.1",
        publicUrl: "https://songs.example.org",
        cookieSecretFile,
        peer: {
          role: "local",
          id: "venue-a",
          primaryUrl,
          token: tokenA,
          syncIntervalSec: 60,
        },
      });
      venueB = await startServer({
        dataDir: venueBDir,
        port: 0,
        host: "127.0.0.1",
        publicUrl: "https://songs.example.org",
        cookieSecretFile,
        peer: {
          role: "local",
          id: "venue-b",
          primaryUrl,
          token: tokenB,
          syncIntervalSec: 60,
        },
      });
      const venueAUrl = `http://127.0.0.1:${String(venueA.port)}`;
      const venueBUrl = `http://127.0.0.1:${String(venueB.port)}`;

      const statusA = await venueA.syncPeerNow!();
      expect(statusA.connected).toBe(true);
      expect(statusA.lastError).toBeUndefined();

      // Venue A has both HEAD (v2) and historical (v1) LFS objects.
      const headRes = await fetch(
        `${venueAUrl}/api/libraries/${audioId}/files/track.opus`,
      );
      expect(headRes.status).toBe(200);
      expect(Buffer.from(await headRes.arrayBuffer())).toEqual(v2Bytes);

      const histRes = await fetch(
        `${venueAUrl}/api/libraries/${audioId}/at/${v1Commit}/track.opus`,
      );
      expect(histRes.status).toBe(200);
      expect(Buffer.from(await histRes.arrayBuffer())).toEqual(v1Bytes);

      // Push a new LFS object on Venue A -> syncs to primary -> syncs to Venue B.
      const v3Bytes = Buffer.from("recorded-at-venue-a");
      const v3Ptr = await uploadLfs(venueAUrl, audioId, v3Bytes);
      const putV3 = await fetch(
        `${venueAUrl}/api/libraries/${audioId}/files/local.opus`,
        {
          method: "PUT",
          headers: { Cookie: cookie },
          body: formatLfsPointer(v3Ptr),
        },
      );
      expect(putV3.status).toBe(200);

      const statusA2 = await venueA.syncPeerNow!();
      expect(statusA2.lastError).toBeUndefined();
      const primaryV3 = await fetch(
        `${primaryUrl}/api/libraries/${audioId}/files/local.opus`,
      );
      expect(primaryV3.status).toBe(200);
      expect(Buffer.from(await primaryV3.arrayBuffer())).toEqual(v3Bytes);

      const statusB = await venueB.syncPeerNow!();
      expect(statusB.lastError).toBeUndefined();
      const venueBV3 = await fetch(
        `${venueBUrl}/api/libraries/${audioId}/files/local.opus`,
      );
      expect(venueBV3.status).toBe(200);
      expect(Buffer.from(await venueBV3.arrayBuffer())).toEqual(v3Bytes);

      // Peer LFS endpoint enforces auth and library existence.
      const unauthBatch = await fetch(
        `${primaryUrl}/api/peer/git/libraries/${audioId}/info/lfs/objects/batch`,
        {
          method: "POST",
          headers: { "Content-Type": LFS_MEDIA_TYPE },
          body: JSON.stringify({ operation: "download", objects: [v1Ptr] }),
        },
      );
      expect(unauthBatch.status).toBe(401);

      const missingBatch = await fetch(
        `${primaryUrl}/api/peer/git/libraries/missing/info/lfs/objects/batch`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenA}`,
            "Content-Type": LFS_MEDIA_TYPE,
          },
          body: JSON.stringify({ operation: "download", objects: [v1Ptr] }),
        },
      );
      expect(missingBatch.status).toBe(404);
    } finally {
      await venueB?.close();
      await venueA?.close();
      await primary.close();
    }
  });

  it("recovers from missing LFS objects on later upload and preserves conflict-branch LFS objects", async () => {
    const token = randomBytes(24).toString("hex");
    const cookieSecretFile = await writeCookieSecret(
      await makeDir("musicociel-lfs-edge-secrets-"),
    );
    const primaryDir = await makeDir("musicociel-lfs-edge-primary-");
    const localDir = await makeDir("musicociel-lfs-edge-local-");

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

    let primary = await startServer({
      dataDir: primaryDir,
      port: 0,
      host: "127.0.0.1",
      cookieSecretFile,
      peer: primaryPeer({ booth: token }),
    });
    const primaryPort = primary.port;
    const primaryUrl = `http://127.0.0.1:${String(primaryPort)}`;
    const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

    let local: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const loginRes = await fetch(`${primaryUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "password123" }),
      });
      const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;
      const makeLibraryPublic = async (name: string) => {
        const response = await fetch(`${primaryUrl}/api/auth/grants`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            subject: "anonymous",
            scope: `library:${name}`,
            roles: ["viewer"],
            level: "admin",
          }),
        });
        expect(response.status).toBe(200);
      };
      const createLib = await fetch(`${primaryUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "mix", public: true }),
      });
      expect(createLib.status).toBe(201);
      const { id: mixId } = (await createLib.json()) as { id: string };

      const patRes = await fetch(`${primaryUrl}/api/auth/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          label: "lfs",
          scopes: [
            { scope: `library:${mixId}`, rights: ["git_pull", "git_push"] },
          ],
        }),
      });
      expect(patRes.status).toBe(201);
      const pat = ((await patRes.json()) as { token: string }).token;
      await makeLibraryPublic(mixId);

      // Commit one valid LFS file and one pointer whose object is not uploaded yet.
      const goodBytes = Buffer.from("good-audio");
      const goodOid = sha(goodBytes);
      await fetch(`${primaryUrl}/git/${mixId}/info/lfs/objects/${goodOid}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${pat}`,
          "Content-Length": String(goodBytes.byteLength),
        },
        body: new Uint8Array(goodBytes),
      });
      await fetch(`${primaryUrl}/api/libraries/${mixId}/files/good.opus`, {
        method: "PUT",
        headers: { Cookie: cookie },
        body: formatLfsPointer({ oid: goodOid, size: goodBytes.byteLength }),
      });

      const lateBytes = Buffer.from("late-uploaded-audio");
      const lateOid = sha(lateBytes);
      await fetch(`${primaryUrl}/api/libraries/${mixId}/files/late.opus`, {
        method: "PUT",
        headers: { Cookie: cookie },
        body: formatLfsPointer({ oid: lateOid, size: lateBytes.byteLength }),
      });

      local = await startServer({
        dataDir: localDir,
        port: 0,
        host: "127.0.0.1",
        cookieSecretFile,
        peer: {
          role: "local",
          id: "booth",
          primaryUrl,
          token,
          syncIntervalSec: 60,
        },
      });
      const localUrl = `http://127.0.0.1:${String(local.port)}`;

      const s1 = await local.syncPeerNow!();
      expect(s1.connected).toBe(true);
      expect(s1.lastError).toContain(lateOid.slice(0, 12));
      // The valid object still synced despite the missing one.
      const goodRes = await fetch(
        `${localUrl}/api/libraries/${mixId}/files/good.opus`,
      );
      expect(goodRes.status).toBe(200);
      expect(Buffer.from(await goodRes.arrayBuffer())).toEqual(goodBytes);

      // Late LFS upload on primary -> next sync recovers and clears lastError.
      const latePut = await fetch(
        `${primaryUrl}/git/${mixId}/info/lfs/objects/${lateOid}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${pat}`,
            "Content-Length": String(lateBytes.byteLength),
          },
          body: new Uint8Array(lateBytes),
        },
      );
      expect(latePut.status).toBe(200);
      const s2 = await local.syncPeerNow!();
      expect(s2.lastError).toBeUndefined();
      const lateRes = await fetch(
        `${localUrl}/api/libraries/${mixId}/files/late.opus`,
      );
      expect(lateRes.status).toBe(200);
      expect(Buffer.from(await lateRes.arrayBuffer())).toEqual(lateBytes);

      // Conflict: stop primary so both sides diverge on good.opus.
      await primary.close();
      const localConflictBytes = Buffer.from("local-conflict-audio");
      const localConflictOid = sha(localConflictBytes);
      const localLfsPut = await fetch(
        `${localUrl}/git/${mixId}/info/lfs/objects/${localConflictOid}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${pat}`,
            "Content-Length": String(localConflictBytes.byteLength),
          },
          body: new Uint8Array(localConflictBytes),
        },
      );
      expect(localLfsPut.status).toBe(200);
      await fetch(`${localUrl}/api/libraries/${mixId}/files/good.opus`, {
        method: "PUT",
        headers: { Cookie: cookie },
        body: formatLfsPointer({
          oid: localConflictOid,
          size: localConflictBytes.byteLength,
        }),
      });

      // Restart primary on the same port and edit good.opus to a different LFS object.
      primary = await startServer({
        dataDir: primaryDir,
        port: primaryPort,
        host: "127.0.0.1",
        cookieSecretFile,
        peer: primaryPeer({ booth: token }),
      });
      const primaryConflictBytes = Buffer.from("primary-conflict-audio");
      const primaryConflictOid = sha(primaryConflictBytes);
      await fetch(
        `${primaryUrl}/git/${mixId}/info/lfs/objects/${primaryConflictOid}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${pat}`,
            "Content-Length": String(primaryConflictBytes.byteLength),
          },
          body: new Uint8Array(primaryConflictBytes),
        },
      );
      await fetch(`${primaryUrl}/api/libraries/${mixId}/files/good.opus`, {
        method: "PUT",
        headers: { Cookie: cookie },
        body: formatLfsPointer({
          oid: primaryConflictOid,
          size: primaryConflictBytes.byteLength,
        }),
      });

      const s3 = await local.syncPeerNow!();
      expect(s3.lastError).toBeUndefined();
      expect(s3.conflicts.length).toBe(1);

      // Local now serves primary's version.
      const resolvedLocal = await fetch(
        `${localUrl}/api/libraries/${mixId}/files/good.opus`,
      );
      expect(Buffer.from(await resolvedLocal.arrayBuffer())).toEqual(
        primaryConflictBytes,
      );

      // Primary received local's conflict-branch LFS object before the reset.
      const conflictObjOnPrimary = await fetch(
        `${primaryUrl}/git/${mixId}/info/lfs/objects/${localConflictOid}`,
        { headers: { Authorization: `Bearer ${pat}` } },
      );
      expect(conflictObjOnPrimary.status).toBe(200);
      expect(Buffer.from(await conflictObjOnPrimary.arrayBuffer())).toEqual(
        localConflictBytes,
      );

      // Late conflict-branch audio: commit a conflicting pointer on local WITHOUT its bytes,
      // let the conflict reset main to primary, then upload the bytes late and verify they reach primary.
      await primary.close();
      const lateConflictBytes = Buffer.from("late-conflict-audio");
      const lateConflictOid = sha(lateConflictBytes);
      await fetch(`${localUrl}/api/libraries/${mixId}/files/good.opus`, {
        method: "PUT",
        headers: { Cookie: cookie },
        body: formatLfsPointer({
          oid: lateConflictOid,
          size: lateConflictBytes.byteLength,
        }),
      });

      primary = await startServer({
        dataDir: primaryDir,
        port: primaryPort,
        host: "127.0.0.1",
        cookieSecretFile,
        peer: primaryPeer({ booth: token }),
      });
      const primaryConflictBytes2 = Buffer.from("primary-conflict-audio-2");
      const primaryConflictOid2 = sha(primaryConflictBytes2);
      await fetch(
        `${primaryUrl}/git/${mixId}/info/lfs/objects/${primaryConflictOid2}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${pat}`,
            "Content-Length": String(primaryConflictBytes2.byteLength),
          },
          body: new Uint8Array(primaryConflictBytes2),
        },
      );
      await fetch(`${primaryUrl}/api/libraries/${mixId}/files/good.opus`, {
        method: "PUT",
        headers: { Cookie: cookie },
        body: formatLfsPointer({
          oid: primaryConflictOid2,
          size: primaryConflictBytes2.byteLength,
        }),
      });

      const s4 = await local.syncPeerNow!();
      expect(s4.conflicts.length).toBe(2);
      const beforeLateConflict = await fetch(
        `${primaryUrl}/git/${mixId}/info/lfs/objects/${lateConflictOid}`,
        { headers: { Authorization: `Bearer ${pat}` } },
      );
      expect(beforeLateConflict.status).toBe(404);

      // Now upload the missing conflict-branch object on the venue; next sync must upload it to primary.
      const lateConflictPut = await fetch(
        `${localUrl}/git/${mixId}/info/lfs/objects/${lateConflictOid}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${pat}`,
            "Content-Length": String(lateConflictBytes.byteLength),
          },
          body: new Uint8Array(lateConflictBytes),
        },
      );
      expect(lateConflictPut.status).toBe(200);
      const s5 = await local.syncPeerNow!();
      expect(s5.lastError).toBeUndefined();
      const afterLateConflict = await fetch(
        `${primaryUrl}/git/${mixId}/info/lfs/objects/${lateConflictOid}`,
        { headers: { Authorization: `Bearer ${pat}` } },
      );
      expect(afterLateConflict.status).toBe(200);
      expect(Buffer.from(await afterLateConflict.arrayBuffer())).toEqual(
        lateConflictBytes,
      );
    } finally {
      await local?.close();
      await primary.close();
    }
  });

  it("uploads LFS audio committed between Pass 1 scan and Git sync", async () => {
    const primaryDir = await makeDir("peer-race-primary-");
    const localDir = await makeDir("peer-race-local-");
    const cookieSecretFile = await writeCookieSecret(primaryDir);
    const token = "r".repeat(40);
    const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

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
      peer: primaryPeer({ booth: token }),
    });
    const primaryUrl = `http://127.0.0.1:${String(primary.port)}`;
    let local: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const loginRes = await fetch(`${primaryUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "password123" }),
      });
      const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;
      const createLib = await fetch(`${primaryUrl}/api/libraries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "race", public: true }),
      });
      expect(createLib.status).toBe(201);
      const { id: raceId } = (await createLib.json()) as { id: string };

      const patRes = await fetch(`${primaryUrl}/api/auth/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          label: "race-test",
          scopes: [
            { scope: `library:${raceId}`, rights: ["git_pull", "git_push"] },
          ],
        }),
      });
      expect(patRes.status).toBe(201);
      const pat = ((await patRes.json()) as { token: string }).token;

      local = await startServer({
        dataDir: localDir,
        port: 0,
        host: "127.0.0.1",
        cookieSecretFile,
        peer: {
          role: "local",
          id: "booth",
          primaryUrl,
          token,
          syncIntervalSec: 3600,
        },
      });
      await local.syncPeerNow!();
      await local.close();
      local = undefined;

      // Drive createPeerSyncService directly and commit a new LFS file right after head() is read.
      const { createPeerSyncService } = await import("../src/server/peer.js");
      const { openLfsStore } = await import("@musicociel/git-lfs/server");
      const { execFileSync } = await import("node:child_process");
      const libDir = join(localDir, "libraries", raceId);
      const adminDir = join(localDir, "admin");
      const store = await openLfsStore(join(localDir, "lfs", raceId));
      const racedBytes = Buffer.from("raced-commit-audio");
      const racedOid = sha(racedBytes);
      let injected = false;

      const sync = createPeerSyncService({
        peerId: "booth",
        primaryUrl,
        token,
        syncIntervalSec: 3600,
        adminDir,
        getLibrary: (lib) =>
          lib.id === raceId
            ? {
                dir: libDir,
                head: async () => {
                  const current = execFileSync("git", ["rev-parse", "HEAD"], {
                    cwd: libDir,
                    encoding: "utf8",
                  }).trim();
                  if (!injected) {
                    injected = true;
                    // Commit a new LFS pointer + store its bytes AFTER Pass 1 reads `current`
                    // so syncRepoWithRemote pushes it without Pass 1 having scanned it.
                    await store.writeBuffer(racedBytes);
                    await writeFile(
                      join(libDir, "raced.opus"),
                      formatLfsPointer({
                        oid: racedOid,
                        size: racedBytes.byteLength,
                      }),
                    );
                    execFileSync("git", ["add", "raced.opus"], { cwd: libDir });
                    execFileSync(
                      "git",
                      [
                        "-c",
                        "user.name=Test",
                        "-c",
                        "user.email=test@example.com",
                        "commit",
                        "-m",
                        "raced audio",
                      ],
                      { cwd: libDir },
                    );
                  }
                  return current;
                },
                lfsStore: async () => store,
              }
            : undefined,
        applyAdminChanges: async () => {},
        onLibraryUpdated: async () => {},
      });
      try {
        await sync.syncNow();
        // Run the follow-up sync; lastPushedHead must NOT have skipped the raced commit.
        const s2 = await sync.syncNow();
        expect(s2.lastError).toBeUndefined();
        const racedOnPrimary = await fetch(
          `${primaryUrl}/git/${raceId}/info/lfs/objects/${racedOid}`,
          { headers: { Authorization: `Bearer ${pat}` } },
        );
        expect(racedOnPrimary.status).toBe(200);
        expect(Buffer.from(await racedOnPrimary.arrayBuffer())).toEqual(
          racedBytes,
        );
      } finally {
        await sync.stop();
      }
    } finally {
      await local?.close();
      await primary.close();
    }
  });
});
