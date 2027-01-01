import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatLfsPointer,
  LFS_MEDIA_TYPE,
  parseLfsPointer,
} from "@musicociel/git-lfs";
import { openWorkingCopy } from "@musicociel/git-server";
import {
  MemoryPublicationStore,
  syncPublication,
} from "@musicociel/publication/client";
import { startServer } from "../src/server/start.js";

const exec = promisify(execFile);
const dirs: string[] = [];

async function tempDir(prefix = "musicociel-lfs-srv-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((d) =>
        rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
      ),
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

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

async function hasGitLfs(): Promise<boolean> {
  try {
    await exec("git-lfs", ["version"]);
    return true;
  } catch {
    return false;
  }
}

describe("Server Git LFS endpoints and transparent read-API resolution", () => {
  it("enforces LFS auth, resolves pointers on /files and /at with Range, and flags lfs in publication.json", async () => {
    const dataDir = await tempDir();
    const libDir = await tempDir("musicociel-lfs-lib-");
    const audioBytes = Buffer.from("OggS-fake-opus-audio-payload-0123456789");
    const audioOid = sha256Hex(audioBytes);
    const pointerText = formatLfsPointer({
      oid: audioOid,
      size: audioBytes.byteLength,
    });
    await writeFile(join(libDir, "grace.cho"), "{title: Amazing Grace}\n");
    await writeFile(join(libDir, "piano.opus"), pointerText);
    await openWorkingCopy(libDir, { init: true });

    const server = await startServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      libraries: { hymns: libDir },
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      const bootstrapSecret = (await server.getBootstrapUrl())
        ? (new URL((await server.getBootstrapUrl())!).searchParams.get("i") ??
          undefined)
        : undefined;
      if (!bootstrapSecret) throw new Error("Missing bootstrap invite URL");
      const signup = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "admin",
          name: "Admin",
          password: "admin-password-123",
          inviteSecret: bootstrapSecret,
        }),
      });
      expect(signup.status).toBe(201);
      const adminCookie = cookieFrom(signup);

      const pullPat = await createPat(baseUrl, adminCookie, "pull", [
        { scope: "library:hymns", rights: ["git_pull"] },
      ]);
      const pushPat = await createPat(baseUrl, adminCookie, "push", [
        { scope: "library:hymns", rights: ["git_push"] },
      ]);

      // Unauthenticated batch -> 401
      const unauthBatch = await fetch(
        `${baseUrl}/git/hymns/info/lfs/objects/batch`,
        {
          method: "POST",
          headers: { "Content-Type": LFS_MEDIA_TYPE },
          body: JSON.stringify({
            operation: "upload",
            objects: [{ oid: audioOid, size: audioBytes.byteLength }],
          }),
        },
      );
      expect(unauthBatch.status).toBe(401);

      // git_pull PAT cannot upload -> 403
      const pullUploadBatch = await fetch(
        `${baseUrl}/git/hymns/info/lfs/objects/batch`,
        {
          method: "POST",
          headers: {
            "Content-Type": LFS_MEDIA_TYPE,
            Authorization: `Bearer ${pullPat}`,
          },
          body: JSON.stringify({
            operation: "upload",
            objects: [{ oid: audioOid, size: audioBytes.byteLength }],
          }),
        },
      );
      expect(pullUploadBatch.status).toBe(403);

      // git_push PAT uploads the LFS object
      const pushBatch = await fetch(
        `${baseUrl}/git/hymns/info/lfs/objects/batch`,
        {
          method: "POST",
          headers: {
            "Content-Type": LFS_MEDIA_TYPE,
            Authorization: `Bearer ${pushPat}`,
          },
          body: JSON.stringify({
            operation: "upload",
            objects: [{ oid: audioOid, size: audioBytes.byteLength }],
          }),
        },
      );
      expect(pushBatch.status).toBe(200);
      const pushJson = (await pushBatch.json()) as {
        objects: Array<{ actions?: { upload?: { href: string } } }>;
      };
      const uploadHref = pushJson.objects[0]!.actions!.upload!.href;

      const putRes = await fetch(uploadHref, {
        method: "PUT",
        headers: { Authorization: `Bearer ${pushPat}` },
        body: audioBytes,
      });
      expect(putRes.status).toBe(200);

      // git_pull PAT can download via batch API
      const pullBatch = await fetch(
        `${baseUrl}/git/hymns/info/lfs/objects/batch`,
        {
          method: "POST",
          headers: {
            "Content-Type": LFS_MEDIA_TYPE,
            Authorization: `Bearer ${pullPat}`,
          },
          body: JSON.stringify({
            operation: "download",
            objects: [{ oid: audioOid, size: audioBytes.byteLength }],
          }),
        },
      );
      expect(pullBatch.status).toBe(200);
      const pullJson = (await pullBatch.json()) as {
        objects: Array<{ actions?: { download?: { href: string } } }>;
      };
      const dlRes = await fetch(pullJson.objects[0]!.actions!.download!.href, {
        headers: { Authorization: `Bearer ${pullPat}` },
      });
      expect(dlRes.status).toBe(200);
      expect(Buffer.from(await dlRes.arrayBuffer())).toEqual(audioBytes);

      // publication.json flags piano.opus as lfs: true with real oid & size
      const pubRes = await fetch(
        `${baseUrl}/api/libraries/hymns/publication.json`,
        { headers: { Cookie: adminCookie } },
      );
      expect(pubRes.status).toBe(200);
      const pub = (await pubRes.json()) as {
        version: string;
        files: Array<{
          path: string;
          sha256: string;
          size: number;
          lfs?: boolean;
        }>;
      };
      const audioEntry = pub.files.find((f) => f.path === "piano.opus");
      expect(audioEntry).toEqual({
        path: "piano.opus",
        sha256: audioOid,
        size: audioBytes.byteLength,
        lfs: true,
      });

      // syncPublication skips LFS files by default, includes them with includeLfs: true
      const authedFetch: typeof fetch = (input, init) =>
        fetch(input, {
          ...init,
          headers: {
            ...(init?.headers as Record<string, string> | undefined),
            Cookie: adminCookie,
          },
        });
      const defaultStore = new MemoryPublicationStore();
      const defaultSync = await syncPublication({
        fetch: authedFetch,
        baseUrl: `${baseUrl}/api/libraries/hymns/`,
        store: defaultStore,
      });
      expect(defaultSync.downloaded).toEqual(["grace.cho"]);

      const fullStore = new MemoryPublicationStore();
      const fullSync = await syncPublication({
        fetch: authedFetch,
        baseUrl: `${baseUrl}/api/libraries/hymns/`,
        store: fullStore,
        includeLfs: true,
      });
      expect(fullSync.downloaded.sort()).toEqual(["grace.cho", "piano.opus"]);
      expect(Buffer.from((await fullStore.get("piano.opus"))!.bytes)).toEqual(
        audioBytes,
      );

      // Read API /files/<path> resolves LFS transparently with Range & audio Content-Type
      const fileRes = await fetch(
        `${baseUrl}/api/libraries/hymns/files/piano.opus`,
        {
          headers: { Cookie: adminCookie, Range: "bytes=0-3" },
        },
      );
      expect(fileRes.status).toBe(206);
      expect(fileRes.headers.get("content-type")).toBe(
        "audio/ogg; codecs=opus",
      );
      expect(await fileRes.text()).toBe("OggS");

      // ?raw=1 returns the raw LFS pointer text
      const rawRes = await fetch(
        `${baseUrl}/api/libraries/hymns/files/piano.opus?raw=1`,
        { headers: { Cookie: adminCookie } },
      );
      expect(rawRes.status).toBe(200);
      expect(parseLfsPointer(await rawRes.text())).toEqual({
        oid: audioOid,
        size: audioBytes.byteLength,
      });
    } finally {
      await server.close();
    }
  });

  it("isolates LFS objects per library so pull access on one library cannot read another library's objects", async () => {
    const dataDir = await tempDir();
    const publicDir = await tempDir("musicociel-lfs-pub-");
    const privateDir = await tempDir("musicociel-lfs-priv-");
    await writeFile(join(publicDir, "pub.cho"), "{title: Public}\n");
    await writeFile(join(privateDir, "priv.cho"), "{title: Private}\n");
    await openWorkingCopy(publicDir, { init: true });
    await openWorkingCopy(privateDir, { init: true });

    const server = await startServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      libraries: { pub: publicDir, priv: privateDir },
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      const bootstrapSecret = (await server.getBootstrapUrl())
        ? (new URL((await server.getBootstrapUrl())!).searchParams.get("i") ??
          undefined)
        : undefined;
      if (!bootstrapSecret) throw new Error("Missing bootstrap invite URL");
      const signup = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "admin",
          name: "Admin",
          password: "admin-password-123",
          inviteSecret: bootstrapSecret,
        }),
      });
      expect(signup.status).toBe(201);
      const adminCookie = cookieFrom(signup);

      const privPushPat = await createPat(baseUrl, adminCookie, "priv-push", [
        { scope: "library:priv", rights: ["git_push"] },
      ]);
      const pubPullPat = await createPat(baseUrl, adminCookie, "pub-pull", [
        { scope: "library:pub", rights: ["git_pull"] },
      ]);

      const secretAudio = Buffer.from("PRIVATE-LIBRARY-AUDIO-SECRET");
      const secretOid = sha256Hex(secretAudio);

      // Upload secretAudio to priv library
      const putRes = await fetch(
        `${baseUrl}/git/priv/info/lfs/objects/${secretOid}`,
        {
          method: "PUT",
          headers: { Authorization: `Bearer ${privPushPat}` },
          body: secretAudio,
        },
      );
      expect(putRes.status).toBe(200);

      // Caller with git_pull on pub cannot download priv's object via pub's LFS endpoint
      const crossGet = await fetch(
        `${baseUrl}/git/pub/info/lfs/objects/${secretOid}`,
        { headers: { Authorization: `Bearer ${pubPullPat}` } },
      );
      expect(crossGet.status).toBe(404);

      const crossBatch = await fetch(
        `${baseUrl}/git/pub/info/lfs/objects/batch`,
        {
          method: "POST",
          headers: {
            "Content-Type": LFS_MEDIA_TYPE,
            Authorization: `Bearer ${pubPullPat}`,
          },
          body: JSON.stringify({
            operation: "download",
            objects: [{ oid: secretOid, size: secretAudio.byteLength }],
          }),
        },
      );
      expect(crossBatch.status).toBe(200);
      const crossBatchJson = (await crossBatch.json()) as {
        objects: Array<{ error?: { code: number } }>;
      };
      expect(crossBatchJson.objects[0]?.error?.code).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("supports real git-lfs push and clone over /git/<library>", async () => {
    if (!(await hasGitLfs())) return;

    const dataDir = await tempDir();
    const libDir = await tempDir("musicociel-lfs-cli-lib-");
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
      const bootstrapSecret = (await server.getBootstrapUrl())
        ? (new URL((await server.getBootstrapUrl())!).searchParams.get("i") ??
          undefined)
        : undefined;
      if (!bootstrapSecret) throw new Error("Missing bootstrap invite URL");
      const signup = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "admin",
          name: "Admin",
          password: "admin-password-123",
          inviteSecret: bootstrapSecret,
        }),
      });
      expect(signup.status).toBe(201);
      const adminCookie = cookieFrom(signup);
      const pat = await createPat(baseUrl, adminCookie, "cli", [
        { scope: "library:hymns", rights: ["git_push"] },
      ]);
      const remoteUrl = `http://admin:${encodeURIComponent(pat)}@127.0.0.1:${server.port}/git/hymns`;
      const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };

      const clone1 = await tempDir("musicociel-lfs-clone1-");
      await exec("git", ["clone", "--", remoteUrl, clone1], {
        env,
      });
      await exec("git", ["lfs", "install", "--local"], { cwd: clone1, env });
      await exec("git", ["lfs", "track", "*.opus"], { cwd: clone1, env });
      const stemBytes = Buffer.from("REAL-GIT-LFS-STEM-PAYLOAD-9876543210");
      await writeFile(join(clone1, "vocals.opus"), stemBytes);
      await exec("git", ["add", ".gitattributes", "vocals.opus"], {
        cwd: clone1,
        env,
      });
      await exec(
        "git",
        [
          "-c",
          "user.name=Tester",
          "-c",
          "user.email=tester@example.com",
          "commit",
          "-m",
          "Add vocals stem",
        ],
        { cwd: clone1, env },
      );
      await exec("git", ["push", "origin", "HEAD"], { cwd: clone1, env });

      // Second clone fetches the real LFS object from the server
      const clone2 = await tempDir("musicociel-lfs-clone2-");
      await exec("git", ["clone", "--", remoteUrl, clone2], {
        env,
      });
      expect(await readFile(join(clone2, "vocals.opus"))).toEqual(stemBytes);

      // Server read API also serves the pushed audio bytes transparently
      const apiRes = await fetch(
        `${baseUrl}/api/libraries/hymns/files/vocals.opus`,
        { headers: { Cookie: adminCookie } },
      );
      expect(apiRes.status).toBe(200);
      expect(Buffer.from(await apiRes.arrayBuffer())).toEqual(stemBytes);
    } finally {
      await server.close();
    }
  });
});
