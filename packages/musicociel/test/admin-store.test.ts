import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createAccountStore, createAuth } from "@musicociel/auth/server";
import { createMusicocielAuthPolicy } from "../src/protocol/rights.js";
import { createGitAdminStore } from "../src/server/admin-store.js";
import { createDisplayGroupStore } from "../src/server/display-groups.js";
import { startServer } from "../src/server/start.js";

const exec = promisify(execFile);

describe("Git-backed admin store", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "musicociel-admin-git-"));
    tempDirs.push(dir);
    return dir;
  }

  it("commits per-entity auth and display-group files into the admin repo without secrets or sessions", async () => {
    const dataDir = await makeDir();
    const adminStore = await createGitAdminStore(dataDir);
    const accounts = await createAccountStore(join(dataDir, "auth"), {
      store: adminStore,
    });
    const auth = await createAuth({
      dataDir,
      store: adminStore,
      policy: createMusicocielAuthPolicy(),
    });
    const displaysA = await createDisplayGroupStore(dataDir, {
      store: adminStore,
    });
    const displaysB = await createDisplayGroupStore(dataDir, {
      store: adminStore,
    });

    const user = await accounts.createUser({
      username: "admin",
      password: "password123",
    });
    await auth.grantSystem(`user:${user.id}`, "server", ["admin"]);
    const { device } = await auth.createDeviceAsSystem("Projector");
    const group = await displaysA.create("Sanctuary", [device.id]);
    await auth.flush();

    const files = await adminStore.list("");
    expect(files).toContain(`users/${user.id}.json`);
    expect(files).toContain(`devices/${device.id}.json`);
    expect(files).toContain(`display-groups/${group.id}.json`);
    expect(files.some((f) => f.startsWith("grants/"))).toBe(true);
    expect(files).not.toContain("cookie-secret");
    expect(files).not.toContain("sessions.json");

    // Verify real git commits exist in <dataDir>/admin.
    const { stdout } = await exec("git", ["log", "--oneline"], {
      cwd: adminStore.dir,
    });
    expect(stdout.trim().split("\n").length).toBeGreaterThanOrEqual(4);

    // DisplayGroupStore.reload() picks up external commits.
    expect(displaysB.get(group.id)).toBeUndefined();
    await displaysB.reload();
    expect(displaysB.get(group.id)?.name).toBe("Sanctuary");
  });

  it("stores managed libraries as per-library libraries/<id>.json files in the admin repo", async () => {
    const dataDir = await makeDir();
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    try {
      const adminStore = await createGitAdminStore(dataDir);
      const accounts = await createAccountStore(join(dataDir, "auth"), {
        store: adminStore,
      });
      const admin = await accounts.createUser({
        username: "owner",
        password: "password123",
      });
      const auth = await createAuth({
        dataDir,
        store: adminStore,
        policy: createMusicocielAuthPolicy(),
      });
      await auth.grantSystem(`user:${admin.id}`, "server", ["admin"]);
      await auth.flush();
    } finally {
      await server.close();
    }

    // Restart server so it loads the admin user from the admin store, then create & delete a managed library.
    const server2 = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    try {
      const baseUrl = `http://127.0.0.1:${String(server2.port)}`;
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "owner", password: "password123" }),
      });
      expect(loginRes.status).toBe(200);
      const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

      const createRes = await fetch(`${baseUrl}/api/libraries`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
        },
        body: JSON.stringify({ name: "worship", public: false }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: string; name: string };
      expect(created).toEqual({
        id: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
        ),
        name: "worship",
      });

      const adminStore = await createGitAdminStore(dataDir);
      const filesAfterCreate = await adminStore.list("libraries");
      expect(filesAfterCreate).toEqual([`libraries/${created.id}.json`]);
      const raw = await adminStore.read(`libraries/${created.id}.json`);
      expect(JSON.parse(raw ?? "{}")).toEqual({
        id: created.id,
        name: "worship",
      });

      const deleteRes = await fetch(`${baseUrl}/api/libraries/${created.id}`, {
        method: "DELETE",
        headers: { Cookie: cookie },
      });
      expect(deleteRes.status).toBe(204);
      expect(await adminStore.list("libraries")).toEqual([]);
    } finally {
      await server2.close();
    }
  });

  it("serializes concurrent display-group mutations so display assignments cannot duplicate after restart", async () => {
    const dataDir = await makeDir();
    const baseStore = await createGitAdminStore(dataDir);

    let inFlight = 0;
    let maxInFlight = 0;
    let commitCount = 0;
    let releaseFirstCommit: (() => void) | undefined;
    const firstCommitStarted = new Promise<void>((resolve) => {
      const origCommit = baseStore.commit.bind(baseStore);
      baseStore.commit = async (changes, message) => {
        commitCount += 1;
        const callIndex = commitCount;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (callIndex === 2) {
            resolve();
            await new Promise<void>((r) => {
              releaseFirstCommit = r;
            });
          }
          await origCommit(changes, message);
        } finally {
          inFlight -= 1;
        }
      };
    });

    const displays = await createDisplayGroupStore(dataDir, {
      store: baseStore,
    });
    const groupA = await displays.create("Sanctuary", ["display-1"]);
    expect(commitCount).toBe(1);

    // Fire concurrent mutations touching the same display assignment, plus a reload.
    const createBP = displays.create("Lobby", ["display-1"]);
    await firstCommitStarted;
    const updateAP = displays.update(groupA.id, { name: "Main Hall" });
    const reloadP = displays.reload();
    releaseFirstCommit?.();

    const [groupB, updatedA] = await Promise.all([createBP, updateAP, reloadP]);
    expect(maxInFlight).toBe(1);
    expect(groupB.displayClientIds).toEqual(["display-1"]);
    expect(updatedA?.name).toBe("Main Hall");
    expect(updatedA?.displayClientIds).toEqual([]);

    // Reopen a fresh store from the persisted admin repo (simulating restart).
    const restarted = await createDisplayGroupStore(dataDir, {
      store: await createGitAdminStore(dataDir),
    });
    const allGroups = restarted.list();
    const ownersOfDisplay1 = allGroups.filter((g) =>
      g.displayClientIds.includes("display-1"),
    );
    expect(ownersOfDisplay1).toHaveLength(1);
    expect(ownersOfDisplay1[0]?.id).toBe(groupB.id);
    expect(restarted.get(groupA.id)?.name).toBe("Main Hall");
    expect(restarted.get(groupA.id)?.displayClientIds).toEqual([]);
  });

  it("refuses changes to a library replaced since it was read", async () => {
    const store = await createGitAdminStore(await makeDir());
    const path = "libraries/lib-songs.json";
    const record = (id: string, marker = 0) =>
      JSON.stringify({ id, name: "songs", marker });
    const old = record("lib-old");
    const replacement = record("lib-new");
    await store.commit([{ path, content: replacement }], "Replace");

    for (const content of [null, record("lib-old", true)])
      await expect(
        store.commit([{ path, content, previous: old }], "Stale change"),
      ).rejects.toMatchObject({ statusCode: 409 });
    expect(await store.read(path)).toBe(replacement);
  });
});
