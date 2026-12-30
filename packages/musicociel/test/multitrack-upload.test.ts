import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { parseArrangement } from "@musicociel/format";
import { formatLfsPointer, openLfsStore } from "@musicociel/git-lfs/server";
import { publishSite } from "../src/server/publish.js";
import { startServer } from "../src/server/start.js";

const run = promisify(execFile);

const dirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop()!, { recursive: true, force: true });
  }
});

async function git(cwd: string, ...args: string[]): Promise<void> {
  await run("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

async function createSampleLibrary(root: string): Promise<string> {
  const libDir = join(root, "songs");
  await mkdir(libDir, { recursive: true });
  await git(libDir, "init", "--object-format=sha256", "-b", "main");
  await writeFile(
    join(libDir, "amazing-grace.cho"),
    "{title: Amazing Grace}\n\n[G]Amazing [C]grace\n",
  );
  await git(libDir, "add", ".");
  await git(libDir, "commit", "-m", "Initial");
  return libDir;
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

describe("multi-track LFS upload and atomic commit API", () => {
  it("streams LFS uploads, commits pointers + arrangement atomically, enforces editor auth and conflicts", async () => {
    const root = await tempDir("musicociel-upload-");
    const libDir = await createSampleLibrary(root);
    const dataDir = join(root, "data");

    const started = await startServer({
      port: 0,
      host: "127.0.0.1",
      dataDir,
      libraries: { songs: libDir },
    });
    const baseUrl = `http://127.0.0.1:${started.port}`;

    try {
      // Bootstrap admin/editor user
      const bootstrapUrl = await started.getBootstrapUrl();
      const bootstrapSecret = bootstrapUrl
        ? new URL(bootstrapUrl).searchParams.get("i")
        : null;
      if (!bootstrapSecret) throw new Error("Missing bootstrap invite");
      const adminSignup = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "editor",
          name: "Editor",
          password: "editor-password-123",
          inviteSecret: bootstrapSecret,
        }),
      });
      expect(adminSignup.status).toBe(201);
      const editorCookie = cookieFrom(adminSignup);

      // Invite a viewer-only user
      const inviteRes = await fetch(`${baseUrl}/api/auth/invites`, {
        method: "POST",
        headers: {
          Cookie: editorCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          label: "Viewer invite",
          groups: [],
          grants: [
            { scope: "auth", roles: ["localPassword"] },
            { scope: "library:songs", roles: ["viewer"] },
          ],
          expiresInMinutes: 60,
        }),
      });
      expect(inviteRes.status).toBe(201);
      const { invite: inviteData } = (await inviteRes.json()) as {
        invite: { secret: string };
      };

      const viewerSignup = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "viewer",
          name: "Viewer",
          password: "viewer-password-123",
          inviteSecret: inviteData.secret,
        }),
      });
      expect(viewerSignup.status).toBe(201);
      const viewerCookie = cookieFrom(viewerSignup);

      const audioBytes = new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
        0x01, 0x02, 0x03, 0x04,
      ]);
      const audioOid = createHash("sha256").update(audioBytes).digest("hex");

      // Viewer cannot upload LFS blobs
      const viewerUpload = await fetch(`${baseUrl}/api/libraries/songs/lfs`, {
        method: "POST",
        headers: {
          Cookie: viewerCookie,
          "Content-Type": "application/octet-stream",
        },
        body: audioBytes,
      });
      expect(viewerUpload.status).toBe(403);

      // Editor uploads audio blob
      const uploadRes = await fetch(`${baseUrl}/api/libraries/songs/lfs`, {
        method: "POST",
        headers: {
          Cookie: editorCookie,
          "Content-Type": "application/octet-stream",
        },
        body: audioBytes,
      });
      expect(uploadRes.status).toBe(200);
      const uploaded = (await uploadRes.json()) as {
        oid: string;
        size: number;
      };
      expect(uploaded.oid).toBe(audioOid);
      expect(uploaded.size).toBe(audioBytes.byteLength);

      // HEAD confirms presence for editors, but not for viewers
      const headRes = await fetch(
        `${baseUrl}/api/libraries/songs/lfs/${audioOid}`,
        {
          method: "HEAD",
          headers: { Cookie: editorCookie },
        },
      );
      expect(headRes.status).toBe(200);
      const viewerHeadRes = await fetch(
        `${baseUrl}/api/libraries/songs/lfs/${audioOid}`,
        {
          method: "HEAD",
          headers: { Cookie: viewerCookie },
        },
      );
      expect(viewerHeadRes.status).toBe(404);

      // Commit with missing LFS object is rejected with 422
      const missingRes = await fetch(`${baseUrl}/api/libraries/songs/commit`, {
        method: "POST",
        headers: {
          Cookie: editorCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: "Invalid missing LFS",
          files: [
            {
              path: "audio/missing.wav",
              lfs: { oid: "f".repeat(64), size: 10 },
            },
          ],
        }),
      });
      expect(missingRes.status).toBe(422);

      // Atomic commit of .gitattributes + LFS pointer + .musicociel arrangement
      const arrangementYaml = [
        "format: musicociel/1",
        "leadsheet: amazing-grace.cho",
        "tracks:",
        "  - id: trk_guitar",
        "    name: Guitar",
        "    file: audio/amazing-grace-trk_guitar.wav",
        "    offset: 0",
        "    gain: 1",
        "    pan: -0.2",
        "markers:",
        "  - time: 1.5",
        "    position:",
        "      section: 0",
        "",
      ].join("\n");

      const pubBefore = (await (
        await fetch(`${baseUrl}/api/libraries/songs/publication.json`, {
          headers: { Cookie: editorCookie },
        })
      ).json()) as { version: string };

      const commitRes = await fetch(`${baseUrl}/api/libraries/songs/commit`, {
        method: "POST",
        headers: {
          Cookie: editorCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          baseCommit: pubBefore.version,
          message: "Update arrangement amazing-grace.musicociel",
          ensureLfsAttributes: ["*.wav"],
          files: [
            {
              path: "audio/amazing-grace-trk_guitar.wav",
              lfs: { oid: audioOid, size: audioBytes.byteLength },
            },
            {
              path: "amazing-grace.musicociel",
              content: arrangementYaml,
            },
          ],
        }),
      });
      expect(commitRes.status).toBe(200);
      const commitPayload = (await commitRes.json()) as { commit: string };
      expect(commitPayload.commit).not.toBe(pubBefore.version);

      // Base64 files use the same atomic endpoint for batched binary uploads
      const binaryBytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
      const base64Res = await fetch(`${baseUrl}/api/libraries/songs/commit`, {
        method: "POST",
        headers: {
          Cookie: editorCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: "Upload files",
          files: [
            {
              path: "binary/sample.bin",
              content: Buffer.from(binaryBytes).toString("base64"),
              encoding: "base64",
            },
          ],
        }),
      });
      expect(base64Res.status).toBe(200);
      const binaryRes = await fetch(
        `${baseUrl}/api/libraries/songs/files/binary/sample.bin`,
        { headers: { Cookie: viewerCookie } },
      );
      expect(binaryRes.status).toBe(200);
      expect(new Uint8Array(await binaryRes.arrayBuffer())).toEqual(
        binaryBytes,
      );

      const invalidBase64Res = await fetch(
        `${baseUrl}/api/libraries/songs/commit`,
        {
          method: "POST",
          headers: {
            Cookie: editorCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            files: [
              {
                path: "binary/invalid.bin",
                content: "not valid base64!",
                encoding: "base64",
              },
            ],
          }),
        },
      );
      expect(invalidBase64Res.status).toBe(400);

      // Stale baseCommit returns 409 Conflict
      const conflictRes = await fetch(`${baseUrl}/api/libraries/songs/commit`, {
        method: "POST",
        headers: {
          Cookie: editorCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          baseCommit: pubBefore.version,
          message: "Stale update",
          files: [
            { path: "amazing-grace.musicociel", content: arrangementYaml },
          ],
        }),
      });
      expect(conflictRes.status).toBe(409);

      // Viewer reads the arrangement and transparently gets the real audio bytes
      const viewerArrRes = await fetch(
        `${baseUrl}/api/libraries/songs/files/amazing-grace.musicociel`,
        { headers: { Cookie: viewerCookie } },
      );
      expect(viewerArrRes.status).toBe(200);
      const parsed = parseArrangement(await viewerArrRes.text());
      expect(parsed.tracks).toHaveLength(1);
      expect(parsed.tracks[0]?.name).toBe("Guitar");
      expect(parsed.markers).toHaveLength(1);

      const viewerAudioRes = await fetch(
        `${baseUrl}/api/libraries/songs/files/audio/amazing-grace-trk_guitar.wav`,
        { headers: { Cookie: viewerCookie } },
      );
      expect(viewerAudioRes.status).toBe(200);
      expect(new Uint8Array(await viewerAudioRes.arrayBuffer())).toEqual(
        audioBytes,
      );

      // Raw file in working tree is the LFS pointer
      const pointerText = await readFile(
        join(libDir, "audio/amazing-grace-trk_guitar.wav"),
        "utf8",
      );
      expect(pointerText).toBe(
        formatLfsPointer({ oid: audioOid, size: audioBytes.byteLength }),
      );

      // .gitattributes was updated
      const gitattributes = await readFile(
        join(libDir, ".gitattributes"),
        "utf8",
      );
      expect(gitattributes).toContain(
        "*.wav filter=lfs diff=lfs merge=lfs -text",
      );
    } finally {
      await started.close();
    }
  });
});

describe("static site publication with LFS audio", () => {
  it("skips LFS audio by default and includes resolved audio with includeAudio: true", async () => {
    const root = await tempDir("musicociel-publish-lfs-");
    const libDir = await createSampleLibrary(root);
    const clientDir = join(root, "client");
    await mkdir(clientDir, { recursive: true });
    await writeFile(
      join(clientDir, "index.html"),
      "<!doctype html><html><body></body></html>",
    );

    const lfsDir = join(root, "lfs");
    const store = await openLfsStore(lfsDir);

    const audioBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4, 5]);
    const pointer = await store.writeBuffer(audioBytes);

    await mkdir(join(libDir, "audio"), { recursive: true });
    await writeFile(
      join(libDir, "audio/amazing-grace-piano.opus"),
      formatLfsPointer(pointer),
    );
    await writeFile(
      join(libDir, "amazing-grace.musicociel"),
      [
        "format: musicociel/1",
        "leadsheet: amazing-grace.cho",
        "tracks:",
        "  - id: trk_piano",
        "    name: Piano",
        "    file: audio/amazing-grace-piano.opus",
        "",
      ].join("\n"),
    );

    const outDefault = join(root, "out-default");
    await publishSite({
      sources: [{ name: "songs", dir: libDir }],
      outDir: outDefault,
      clientDir,
      lfsDir,
    });
    const manifestDefault = JSON.parse(
      await readFile(
        join(outDefault, "publications/songs/publication.json"),
        "utf8",
      ),
    ) as { files: Array<{ path: string; lfs?: boolean }> };
    expect(
      manifestDefault.files.some(
        (f) => f.path === "audio/amazing-grace-piano.opus",
      ),
    ).toBe(false);

    const outWithAudio = join(root, "out-with-audio");
    await publishSite({
      sources: [{ name: "songs", dir: libDir }],
      outDir: outWithAudio,
      clientDir,
      includeAudio: true,
      lfsDir,
    });
    const manifestAudio = JSON.parse(
      await readFile(
        join(outWithAudio, "publications/songs/publication.json"),
        "utf8",
      ),
    ) as { files: Array<{ path: string; lfs?: boolean }> };
    const audioEntry = manifestAudio.files.find(
      (f) => f.path === "audio/amazing-grace-piano.opus",
    );
    expect(audioEntry?.lfs).toBe(true);
    const publishedBytes = await readFile(
      join(
        outWithAudio,
        "publications/songs/files/audio/amazing-grace-piano.opus",
      ),
    );
    expect(new Uint8Array(publishedBytes)).toEqual(audioBytes);
  });
});
