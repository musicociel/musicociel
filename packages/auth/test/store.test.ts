import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAccountStore,
  createAuth,
  createCookieSigner,
  createDirFileStore,
  loadOrCreateCookieSecret,
  type AdminFileChange,
  type AdminFileStore,
} from "../src/server.js";
import type { AuthPolicy } from "../src/index.js";

const policy: AuthPolicy = {
  roles: {
    server: { flat: ["admin"] },
    "library:": { ordered: ["viewer", "editor", "owner"], manageRole: "owner" },
  },
  admin: { scope: "server", role: "admin" },
  passAllowed: () => true,
  deviceAllowed: () => true,
  patAllowed: () => true,
};

function countingStore(inner: AdminFileStore): AdminFileStore & {
  commits: Array<{ message: string; changes: AdminFileChange[] }>;
} {
  const commits: Array<{ message: string; changes: AdminFileChange[] }> = [];
  return {
    commits,
    list: (prefix) => inner.list(prefix),
    read: (path) => inner.read(path),
    async commit(changes, message) {
      commits.push({ message, changes });
      await inner.commit(changes, message);
    },
  };
}

describe("cookie secret & stateless sessions & AdminFileStore", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "musicociel-auth-store-"));
    tempDirs.push(dir);
    return dir;
  }

  it("reads the cookie secret from a configured file and never creates that file", async () => {
    const dir = await makeDir();
    const file = join(dir, "shared-key");
    await expect(loadOrCreateCookieSecret(dir, file)).rejects.toThrow(
      /ENOENT/u,
    );

    const hex = randomBytes(32).toString("hex");
    await writeFile(file, hex);
    const secret = await loadOrCreateCookieSecret(dir, file);
    expect(secret.toString("hex")).toBe(hex);

    for (const invalid of ["too-short", `${hex}\n`]) {
      await writeFile(file, invalid);
      await expect(loadOrCreateCookieSecret(dir, file)).rejects.toThrow(
        /Cookie secret file/u,
      );
    }
    expect(await readdir(dir)).toEqual(["shared-key"]);
  });

  it("validates stateless sessions across two instances and revokes via sessionVersion + reload", async () => {
    const dir = await makeDir();
    const store = countingStore(createDirFileStore(dir));
    const serverA = await createAccountStore(dir, { store });
    const serverB = await createAccountStore(dir, { store });

    const alice = await serverA.createUser({
      username: "alice",
      password: "password123",
      name: "Alice",
    });
    const verified = await serverA.verifyLocalCredentials(
      "alice",
      "password123",
    );
    expect(verified).toBeDefined();
    if (!verified) return;

    const commitsBeforeSession = store.commits.length;
    const { token } = await serverA.createSession(verified, "local");
    // Creating a stateless session does not write or commit anything.
    expect(store.commits.length).toBe(commitsBeforeSession);

    await serverB.reload();
    const resolvedOnB = await serverB.resolveSession(token);
    expect(resolvedOnB?.id).toBe(alice.id);
    expect(
      resolvedOnB?.sessionHash &&
        serverB.isSessionActive(resolvedOnB.sessionHash),
    ).toBe(true);

    // Revoking all sessions bumps sessionVersion and commits only users/<id>.json.
    await serverA.revokeUserSessions(alice.id);
    const lastCommit = store.commits.at(-1);
    expect(lastCommit?.changes.map((c) => c.path)).toEqual([
      `users/${alice.id}.json`,
    ]);

    expect(await serverA.resolveSession(token)).toBeUndefined();
    await serverB.reload();
    expect(await serverB.resolveSession(token)).toBeUndefined();
    expect(
      resolvedOnB?.sessionHash &&
        serverB.isSessionActive(resolvedOnB.sessionHash),
    ).toBe(false);
  });

  it("does not commit to store when resolving PATs or authenticating devices", async () => {
    const dir = await makeDir();
    const store = countingStore(createDirFileStore(dir));
    const signer = createCookieSigner(randomBytes(32));

    const accounts = await createAccountStore(dir, { store });
    const alice = await accounts.createUser({
      username: "alice",
      password: "password123",
    });
    const { token: patToken } = await accounts.createPat({
      user: { id: alice.id, name: alice.name, provider: "local", groups: [] },
      label: "CI",
    });

    const auth = await createAuth({
      dataDir: dir,
      policy,
      store,
      cookieSigner: signer,
    });
    const { token: clientToken } =
      await auth.createDeviceAsSystem("Main Projector");
    await auth.flush();

    const commitsAfterSetup = store.commits.length;
    const patResolved = await accounts.resolvePat(patToken);
    expect(patResolved?.user.id).toBe(alice.id);
    expect(accounts.listPats(alice.id)[0]?.lastUsed).toBeDefined();

    const fakeReq = {
      headers: { authorization: `Bearer ${clientToken}` },
      socket: {},
    } as unknown as IncomingMessage;
    const principal = await auth.principalOf(fakeReq);
    expect(principal.device?.label).toBe("Main Projector");
    await auth.flush();

    // Neither PAT resolution nor device auth committed to the store.
    expect(store.commits.length).toBe(commitsAfterSetup);
  });

  it("persists single-session revocation across restarts without committing to AdminFileStore", async () => {
    const dir = await makeDir();
    const storeDir = await makeDir();
    const store = countingStore(createDirFileStore(storeDir));
    const accountsA = await createAccountStore(dir, { store });

    await accountsA.createUser({
      username: "bob",
      password: "password123",
    });
    const verified = await accountsA.verifyLocalCredentials(
      "bob",
      "password123",
    );
    expect(verified).toBeDefined();
    if (!verified) return;

    const { token: t1 } = await accountsA.createSession(verified, "local");
    const { token: t2 } = await accountsA.createSession(verified, "local");
    const commitsBefore = store.commits.length;

    await accountsA.revokeSession(t1);
    expect(store.commits.length).toBe(commitsBefore);
    expect(await accountsA.resolveSession(t1)).toBeUndefined();
    expect(await accountsA.resolveSession(t2)).toBeDefined();

    // Simulate process restart with the same dataDir and store.
    const accountsRestarted = await createAccountStore(dir, { store });
    expect(await accountsRestarted.resolveSession(t1)).toBeUndefined();
    expect(await accountsRestarted.resolveSession(t2)).toBeDefined();
  });

  it("reloads auth engine state after external store changes", async () => {
    const dir = await makeDir();
    const store = createDirFileStore(dir);
    const signer = createCookieSigner(randomBytes(32));

    const authA = await createAuth({
      dataDir: dir,
      policy,
      store,
      cookieSigner: signer,
    });
    const authB = await createAuth({
      dataDir: dir,
      policy,
      store,
      cookieSigner: signer,
    });

    const { device } = await authA.createDeviceAsSystem("Stage Tablet");
    await authA.grantSystem(`device:${device.id}`, "library:main", ["viewer"]);
    await authA.flush();

    expect(authB.getDevice(device.id)).toBeUndefined();
    await authB.reload();
    expect(authB.getDevice(device.id)?.label).toBe("Stage Tablet");
    expect(
      authB.listSubjectGrants(`device:${device.id}`).map((g) => g.scope),
    ).toContain("library:main");
  });
});
