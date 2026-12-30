import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { openWorkingCopy } from "@musicociel/git-server";
import { startServer } from "../src/server/start.js";

const exec = promisify(execFile);
const dirs: string[] = [];

async function tempDir(prefix = "musicociel-git-http-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Expected Set-Cookie header");
  return raw.split(";")[0]!;
}

async function createPat(
  baseUrl: string,
  cookie: string,
  label: string,
  scopes?: Array<{ scope: string; rights: string[] }>,
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/tokens`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ label, ...(scopes ? { scopes } : {}) }),
  });
  expect(res.status).toBe(201);
  const data = (await res.json()) as { token: string };
  return data.token;
}

function gitEnvWithAuth(authHeader?: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    ...(authHeader
      ? {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.extraHeader",
          GIT_CONFIG_VALUE_0: `Authorization: ${authHeader}`,
        }
      : {}),
  };
}

describe("User Git smart-HTTP (/git/<library>) and Git rights", () => {
  it("enforces Basic/Bearer PAT auth, Git pull/push/force-push rights, and refreshes library on push", async () => {
    const dataDir = await tempDir();
    const libDir = await tempDir("musicociel-git-lib-");
    await writeFile(join(libDir, "grace.cho"), "{title: Amazing Grace}\n");
    await openWorkingCopy(libDir, { init: true });

    const server = await startServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      libraries: { hymns: libDir },
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      // Bootstrap admin via bootstrap invite
      const bootstrapSecret = (await server.getBootstrapUrl())
        ? (new URL((await server.getBootstrapUrl())!).searchParams.get("i") ??
          undefined)
        : undefined;
      if (!bootstrapSecret) throw new Error("Missing bootstrap invite URL");
      const bootstrapRes = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "admin",
          name: "Admin",
          password: "admin-password-123",
          inviteSecret: bootstrapSecret,
        }),
      });
      expect(bootstrapRes.status).toBe(201);
      const adminCookie = cookieFrom(bootstrapRes);
      const deleteInitialLock = async (criteria: {
        subject?: string | null;
        scope?: string;
        role?: string;
      }) => {
        const response = await fetch(`${baseUrl}/api/auth/locks`, {
          headers: { Cookie: adminCookie },
        });
        expect(response.status).toBe(200);
        const { locks } = (await response.json()) as {
          locks: Array<{
            id: string;
            scope?: string;
            role?: string;
            subject?: string;
          }>;
        };
        const lock = locks.find(
          (candidate) =>
            (criteria.subject === null
              ? candidate.subject === undefined
              : candidate.subject === criteria.subject) &&
            candidate.scope === criteria.scope &&
            candidate.role === criteria.role,
        );
        expect(lock).toBeDefined();
        const removed = await fetch(
          `${baseUrl}/api/auth/locks/${encodeURIComponent(lock!.id)}`,
          { method: "DELETE", headers: { Cookie: adminCookie } },
        );
        expect(removed.status).toBe(204);
      };

      // Create regular user (alice)
      const createUserRes = await fetch(`${baseUrl}/api/auth/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          username: "alice",
          name: "Alice",
          password: "alice-password-123",
        }),
      });
      expect(createUserRes.status).toBe(201);
      const alice = (await createUserRes.json()) as { id: string };

      const loginAliceRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "alice",
          password: "alice-password-123",
        }),
      });
      expect(loginAliceRes.status).toBe(200);
      const aliceCookie = cookieFrom(loginAliceRes);
      const alicePat = await createPat(baseUrl, aliceCookie, "Alice git");
      const prematurePatRes = await fetch(`${baseUrl}/api/auth/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          label: "Premature pull-only",
          scopes: [{ scope: "library:hymns", rights: ["git_pull"] }],
        }),
      });
      expect(prematurePatRes.status).toBe(400);
      expect(await prematurePatRes.json()).toEqual({
        error: "invalid_scopes",
      });

      // 1. Unauthenticated request returns 401 + WWW-Authenticate: Basic
      const unauthRes = await fetch(
        `${baseUrl}/git/hymns/info/refs?service=git-upload-pack`,
      );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("www-authenticate")).toBe(
        'Basic realm="Musicociel"',
      );

      // 2. Grant alice `owner` ONLY (not git_pull/git_push) -> git clone must fail with 403
      const ownerGrantRes = await fetch(`${baseUrl}/api/auth/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          subject: `user:${alice.id}`,
          scope: "library:hymns",
          roles: ["owner"],
        }),
      });
      expect(ownerGrantRes.status).toBe(200);

      const ownerRefRes = await fetch(
        `${baseUrl}/git/hymns/info/refs?service=git-upload-pack`,
        { headers: { Authorization: `Bearer ${alicePat}` } },
      );
      expect(ownerRefRes.status).toBe(403);

      // Owners may assign ordinary Git rights, but the first-start lock keeps them inactive.
      const ownerSelfGitRes = await fetch(`${baseUrl}/api/auth/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          subject: `user:${alice.id}`,
          scope: "library:hymns",
          roles: ["owner", "git_pull"],
        }),
      });
      expect(ownerSelfGitRes.status).toBe(200);
      const lockedOwnerRefRes = await fetch(
        `${baseUrl}/git/hymns/info/refs?service=git-upload-pack`,
        { headers: { Authorization: `Bearer ${alicePat}` } },
      );
      expect(lockedOwnerRefRes.status).toBe(403);

      // Removing the narrow user-independent pull lock activates that ordinary grant.
      await deleteInitialLock({
        subject: null,
        scope: "library:",
        role: "git_pull",
      });
      const alicePullOnlyPat = await createPat(
        baseUrl,
        aliceCookie,
        "Alice pull-only",
        [{ scope: "library:hymns", rights: ["git_pull"] }],
      );

      // 3. With git_pull: git clone succeeds with Basic auth AND .git suffix; push fails with 403
      const cloneDir = join(await tempDir("musicociel-clone-"), "hymns");
      const basicUrl = baseUrl.replace(
        "http://",
        `http://alice:${encodeURIComponent(alicePat)}@`,
      );
      await exec(
        "git",
        ["clone", "--", `${basicUrl}/git/hymns.git`, cloneDir],
        {
          env: gitEnvWithAuth(),
        },
      );
      expect(await readFile(join(cloneDir, "grace.cho"), "utf8")).toBe(
        "{title: Amazing Grace}\n",
      );

      await exec("git", ["-C", cloneDir, "config", "user.name", "Alice"]);
      await exec("git", [
        "-C",
        cloneDir,
        "config",
        "user.email",
        "alice@example.test",
      ]);
      await writeFile(join(cloneDir, "new.cho"), "{title: New Song}\n");
      await exec("git", ["-C", cloneDir, "add", "new.cho"]);
      await exec("git", ["-C", cloneDir, "commit", "-m", "Add new song"]);
      await expect(
        exec("git", ["-C", cloneDir, "push", "origin", "main"], {
          env: gitEnvWithAuth(),
        }),
      ).rejects.toThrow();

      // 4. Grant git_push with git_pull -> push remains locked, while pull stays active
      const pushGrantRes = await fetch(`${baseUrl}/api/auth/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          subject: `user:${alice.id}`,
          scope: "library:hymns",
          roles: ["git_pull", "git_push"],
        }),
      });
      expect(pushGrantRes.status).toBe(200);

      // Pull-only scoped PAT can still pull (Bearer) but cannot push
      const bearerCloneDir = join(
        await tempDir("musicociel-bearer-clone-"),
        "hymns",
      );
      await exec(
        "git",
        ["clone", "--", `${baseUrl}/git/hymns`, bearerCloneDir],
        {
          env: gitEnvWithAuth(`Bearer ${alicePullOnlyPat}`),
        },
      );
      const scopedPushRes = await fetch(
        `${baseUrl}/git/hymns/info/refs?service=git-receive-pack`,
        { headers: { Authorization: `Bearer ${alicePullOnlyPat}` } },
      );
      expect(scopedPushRes.status).toBe(403);

      // The ordinary push grant is still inactive until its narrow lock is removed.
      await expect(
        exec("git", ["-C", cloneDir, "push", "origin", "main"], {
          env: gitEnvWithAuth(),
        }),
      ).rejects.toThrow();
      await deleteInitialLock({
        subject: null,
        scope: "library:",
        role: "git_push",
      });

      // Full PAT pushes successfully and updates the server working copy
      await exec("git", ["-C", cloneDir, "push", "origin", "main"], {
        env: gitEnvWithAuth(),
      });
      expect(await readFile(join(libDir, "new.cho"), "utf8")).toBe(
        "{title: New Song}\n",
      );

      // 5. Non-fast-forward force push is rejected with git_push alone
      await exec("git", ["-C", cloneDir, "reset", "--hard", "HEAD~1"]);
      await writeFile(join(cloneDir, "diverged.cho"), "{title: Diverged}\n");
      await exec("git", ["-C", cloneDir, "add", "diverged.cho"]);
      await exec("git", ["-C", cloneDir, "commit", "-m", "Diverged"]);
      await expect(
        exec("git", ["-C", cloneDir, "push", "--force", "origin", "main"], {
          env: gitEnvWithAuth(),
        }),
      ).rejects.toThrow();

      // Granting git_push_force alone implies git_push/git_pull, but the force-push lock keeps it inactive.
      const forceGrantRes = await fetch(`${baseUrl}/api/auth/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          subject: `user:${alice.id}`,
          scope: "library:hymns",
          roles: ["git_push_force"],
        }),
      });
      expect(forceGrantRes.status).toBe(200);
      await expect(
        exec("git", ["-C", cloneDir, "push", "--force", "origin", "main"], {
          env: gitEnvWithAuth(),
        }),
      ).rejects.toThrow();
      await deleteInitialLock({
        subject: null,
        scope: "library:",
        role: "git_push_force",
      });
      const unlockedForceConfig = (await fetch(`${baseUrl}/api/config`, {
        headers: { Cookie: aliceCookie },
      }).then((res) => res.json())) as {
        rights: { libraries: Record<string, string[]> };
      };
      expect(unlockedForceConfig.rights.libraries.hymns).toContain(
        "git_push_force",
      );
      const forcePat = await createPat(baseUrl, aliceCookie, "Alice force", [
        { scope: "library:hymns", rights: ["git_push_force"] },
      ]);
      const forcePatConfig = (await fetch(`${baseUrl}/api/config`, {
        headers: { Authorization: `Bearer ${forcePat}` },
      }).then((res) => res.json())) as {
        rights: { libraries: Record<string, string[]> };
      };
      expect(forcePatConfig.rights.libraries.hymns).toContain("git_push_force");
      await exec("git", ["-C", cloneDir, "push", "--force", "origin", "main"], {
        env: gitEnvWithAuth(`Bearer ${forcePat}`),
      });
      expect(await readFile(join(libDir, "diverged.cho"), "utf8")).toBe(
        "{title: Diverged}\n",
      );
      await expect(readFile(join(libDir, "new.cho"), "utf8")).rejects.toThrow();

      // 6. Anonymous Git push can be assigned but remains inactive behind its narrower lock.
      const anonPushRes = await fetch(`${baseUrl}/api/auth/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          subject: "anonymous",
          scope: "library:hymns",
          roles: ["git_push"],
        }),
      });
      expect(anonPushRes.status).toBe(200);
      const anonPushRefsRes = await fetch(
        `${baseUrl}/git/hymns/info/refs?service=git-receive-pack`,
      );
      expect(anonPushRefsRes.status).toBe(401);

      // Anonymous pull is likewise an ordinary inactive grant until its narrow lock is removed.
      const anonPullRes = await fetch(`${baseUrl}/api/auth/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          subject: "anonymous",
          scope: "library:hymns",
          roles: ["git_pull", "git_push"],
        }),
      });
      expect(anonPullRes.status).toBe(200);

      const lockedCloneDir = join(
        await tempDir("musicociel-locked-clone-"),
        "hymns",
      );
      await expect(
        exec("git", ["clone", "--", `${baseUrl}/git/hymns`, lockedCloneDir], {
          env: gitEnvWithAuth(),
        }),
      ).rejects.toThrow();
      await deleteInitialLock({
        subject: "anonymous",
        scope: "library:",
        role: "git_pull",
      });

      const anonCloneDir = join(
        await tempDir("musicociel-anon-clone-"),
        "hymns",
      );
      await exec("git", ["clone", "--", `${baseUrl}/git/hymns`, anonCloneDir], {
        env: gitEnvWithAuth(),
      });
      expect(await readFile(join(anonCloneDir, "diverged.cho"), "utf8")).toBe(
        "{title: Diverged}\n",
      );
      await exec("git", ["-C", anonCloneDir, "config", "user.name", "Guest"]);
      await exec("git", [
        "-C",
        anonCloneDir,
        "config",
        "user.email",
        "guest@example.test",
      ]);
      await writeFile(
        join(anonCloneDir, "anonymous.cho"),
        "{title: Anonymous}\n",
      );
      await exec("git", ["-C", anonCloneDir, "add", "anonymous.cho"]);
      await exec("git", [
        "-C",
        anonCloneDir,
        "commit",
        "-m",
        "Add anonymous song",
      ]);
      await expect(
        exec("git", ["-C", anonCloneDir, "push", "origin", "main"], {
          env: gitEnvWithAuth(),
        }),
      ).rejects.toThrow();

      // 7. Guest-pass Git rights are assignable but inactive until the pass lock is removed.
      const passRes = await fetch(`${baseUrl}/api/auth/passes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          label: "Git guest pass",
          grants: [{ scope: "library:hymns", roles: ["git_push"] }],
          expiresInMinutes: 60,
        }),
      });
      expect(passRes.status).toBe(201);
      const { pass } = (await passRes.json()) as { pass: { secret: string } };
      const passRedeemRes = await fetch(`${baseUrl}/api/auth/passes/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: pass.secret }),
      });
      expect(passRedeemRes.status).toBe(200);
      const passCookie = cookieFrom(passRedeemRes);
      const lockedPassConfig = (await fetch(`${baseUrl}/api/config`, {
        headers: { Cookie: passCookie },
      }).then((res) => res.json())) as {
        rights: { libraries: Record<string, string[]> };
      };
      expect(lockedPassConfig.rights.libraries.hymns).not.toContain("git_push");
      await deleteInitialLock({
        subject: "pass",
        scope: "library:",
        role: "git_pull",
      });
      await deleteInitialLock({
        subject: "pass",
        scope: "library:",
        role: "git_push",
      });
      const passConfig = (await fetch(`${baseUrl}/api/config`, {
        headers: { Cookie: passCookie },
      }).then((res) => res.json())) as {
        rights: { libraries: Record<string, string[]> };
      };
      expect(passConfig.rights.libraries.hymns).toContain("git_push");
      expect(passConfig.rights.libraries.hymns).toContain("git_pull");

      // 8. Device Git rights are assignable but inactive until the device lock is removed.
      const pairRes = await fetch(`${baseUrl}/api/auth/devices/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ label: "Git device" }),
      });
      expect(pairRes.status).toBe(201);
      const { pairing } = (await pairRes.json()) as {
        pairing: { secret: string };
      };
      const redeemPairingRes = await fetch(
        `${baseUrl}/api/auth/devices/pair/redeem`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret: pairing.secret }),
        },
      );
      expect(redeemPairingRes.status).toBe(200);
      const pairingResult = (await redeemPairingRes.json()) as {
        device: { id: string };
        token: string;
      };
      const clientGrantRes = await fetch(`${baseUrl}/api/auth/grants`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          subject: `device:${pairingResult.device.id}`,
          scope: "library:hymns",
          roles: ["git_push"],
        }),
      });
      expect(clientGrantRes.status).toBe(200);
      const lockedDeviceConfig = (await fetch(`${baseUrl}/api/config`, {
        headers: { Authorization: `Bearer ${pairingResult.token}` },
      }).then((res) => res.json())) as {
        rights: { libraries: Record<string, string[]> };
      };
      expect(lockedDeviceConfig.rights.libraries.hymns).not.toContain(
        "git_push",
      );
      await deleteInitialLock({
        subject: "device",
        scope: "library:",
        role: "git_pull",
      });
      await deleteInitialLock({
        subject: "device",
        scope: "library:",
        role: "git_push",
      });
      const deviceConfig = (await fetch(`${baseUrl}/api/config`, {
        headers: { Authorization: `Bearer ${pairingResult.token}` },
      }).then((res) => res.json())) as {
        rights: { libraries: Record<string, string[]> };
      };
      expect(deviceConfig.rights.libraries.hymns).toContain("git_push");
      expect(deviceConfig.rights.libraries.hymns).toContain("git_pull");
    } finally {
      await server.close();
    }
  });
});
