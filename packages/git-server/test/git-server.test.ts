import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  createServer as createHttpServer,
  request as httpRequest,
  type AddressInfo,
} from "node:http";
import {
  chmod,
  link,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConflictError,
  createReadApi,
  DirtyError,
  listReachableLfsPointers,
  GitError,
  handleSmartHttp,
  IsDirectoryError,
  negotiateContentEncoding,
  NotFoundError,
  openWorkingCopy,
  ProtectedPathError,
  syncRepoWithRemote,
} from "../src/index.js";

const exec = promisify(execFile);
const directories: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musicociel-git-"));
  directories.push(dir);
  return dir;
}

async function startReadApiServer(
  handler: ReturnType<typeof createReadApi>,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createHttpServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("git working copies", () => {
  it("accepts a caller-supplied author for an initial commit", async () => {
    const dir = await tempDir();
    await openWorkingCopy(dir, {
      init: true,
      initialAuthor: { name: "Device Pseudo", email: "device-id@invalid" },
    });
    const { stdout } = await exec("git", [
      "-C",
      dir,
      "log",
      "-1",
      "--format=%an <%ae>",
    ]);
    expect(stdout.trim()).toBe("Device Pseudo <device-id@invalid>");
  });

  it("delegates read authorization to its injected policy", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "song");
    const repo = await openWorkingCopy(dir, { init: true });
    const requested: unknown[] = [];
    const handler = createReadApi(
      new Map([["choir", repo]]),
      async (_req, name, route, path, commit) => {
        requested.push([name, route, path, commit]);
        return false;
      },
    );
    const server = createHttpServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolveListen);
    });
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/libraries/choir/files/song.cho`,
      );
      expect(response.status).toBe(404);
      expect(requested).toEqual([["choir", "files", "song.cho", undefined]]);
    } finally {
      await new Promise<void>((resolveClose) =>
        server.close(() => resolveClose()),
      );
    }
  });

  it("keeps pinned reads public only when no authorizer is configured", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "song");
    const repo = await openWorkingCopy(dir, { init: true });
    const { url, close } = await startReadApiServer(
      createReadApi(new Map([["choir", repo]])),
    );
    const head = await repo.head();
    try {
      const publication = await fetch(
        `${url}/api/libraries/choir/publication.json`,
      );
      const current = await fetch(`${url}/api/libraries/choir/files/song.cho`);
      const pinned = await fetch(
        `${url}/api/libraries/choir/at/${head}/song.cho`,
      );

      expect(publication.headers.get("cache-control")).toBe("no-cache");
      expect(current.headers.get("cache-control")).toBe("no-cache");
      expect(pinned.headers.get("cache-control")).toBe(
        "public, max-age=31536000, immutable",
      );
    } finally {
      await close();
    }
  });

  it("keeps authorized pinned reads private and checks other read responses", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "song");
    const repo = await openWorkingCopy(dir, { init: true });
    const { url, close } = await startReadApiServer(
      createReadApi(new Map([["choir", repo]]), async () => true),
    );
    const head = await repo.head();
    try {
      const publication = await fetch(
        `${url}/api/libraries/choir/publication.json`,
      );
      const current = await fetch(`${url}/api/libraries/choir/files/song.cho`);
      const pinnedUrl = `${url}/api/libraries/choir/at/${head}/song.cho`;
      const pinned = await fetch(pinnedUrl);
      const notModified = await fetch(pinnedUrl, {
        headers: { "If-None-Match": `"${head}"` },
      });

      expect(publication.headers.get("cache-control")).toBe("no-cache");
      expect(current.headers.get("cache-control")).toBe("no-cache");
      expect(pinned.headers.get("cache-control")).toBe(
        "private, max-age=31536000, immutable",
      );
      expect(notModified.status).toBe(304);
      expect(notModified.headers.get("cache-control")).toBe(
        "private, max-age=31536000, immutable",
      );
    } finally {
      await close();
    }
  });

  it("negotiates Brotli and gzip qualities explicitly", () => {
    expect(negotiateContentEncoding(undefined)).toBeUndefined();
    expect(negotiateContentEncoding("gzip, br")).toBe("br");
    expect(negotiateContentEncoding("br;q=0.1, gzip;q=0.9")).toBe("gzip");
    expect(negotiateContentEncoding("br;q=0, *")).toBe("gzip");
    expect(negotiateContentEncoding("gzip;q=0, *")).toBe("br");
    expect(negotiateContentEncoding("br;q=0, gzip;q=0")).toBeUndefined();
  });

  it("compresses large publication manifests with content negotiation", async () => {
    const dir = await tempDir();
    for (let index = 0; index < 12; index += 1) {
      await writeFile(join(dir, `song-${index}.cho`), `song ${index}`);
    }
    const repo = await openWorkingCopy(dir, { init: true });
    const { url, close } = await startReadApiServer(
      createReadApi(new Map([["choir", repo]])),
    );
    const head = await repo.head();
    try {
      const manifestUrl = `${url}/api/libraries/choir/publication.json`;
      const identity = await fetch(manifestUrl, {
        headers: { "Accept-Encoding": "identity" },
      });
      expect(identity.status).toBe(200);
      expect(identity.headers.get("content-encoding")).toBeNull();
      const uncompressedLength = Number(identity.headers.get("content-length"));
      expect(uncompressedLength).toBeGreaterThan(512);

      const brotli = await fetch(manifestUrl, {
        headers: { "Accept-Encoding": "gzip;q=0.5, br;q=1" },
      });
      expect(brotli.status).toBe(200);
      expect(brotli.headers.get("content-encoding")).toBe("br");
      expect(brotli.headers.get("vary")).toBe("Accept-Encoding");
      expect(brotli.headers.get("cache-control")).toBe("no-cache");
      expect(Number(brotli.headers.get("content-length"))).toBeLessThan(
        uncompressedLength,
      );
      const identityJson = (await identity.json()) as {
        version: string;
        generated: string;
        files: unknown[];
      };
      const brotliJson = (await brotli.json()) as {
        version: string;
        generated: string;
        files: unknown[];
      };
      expect(brotliJson.version).toBe(identityJson.version);
      expect(brotliJson.generated).toBe(identityJson.generated);
      expect(brotliJson.files).toEqual(identityJson.files);

      const gzip = await fetch(manifestUrl, {
        headers: { "Accept-Encoding": "gzip" },
      });
      expect(gzip.headers.get("content-encoding")).toBe("gzip");
      const gzipJson = (await gzip.json()) as { generated: string };
      expect(gzipJson.generated).toBe(identityJson.generated);

      const notModified = await fetch(manifestUrl, {
        headers: {
          "Accept-Encoding": "br",
          "If-None-Match": `"${head}"`,
        },
      });
      expect(notModified.status).toBe(304);
      expect(notModified.headers.get("vary")).toBe("Accept-Encoding");
    } finally {
      await close();
    }
  });

  it("warms publication manifests once per immutable commit", async () => {
    let listings = 0;
    const library = {
      head: async () => "a".repeat(40),
      listFiles: async () => {
        listings += 1;
        return [];
      },
    } as unknown as WorkingCopy;
    const handler = createReadApi(new Map([["choir", library]]));

    await handler.warmPublications();
    await handler.warmPublications();

    expect(listings).toBe(1);
  });

  it("serves OpenSong and XML files as plain text with nosniff", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "quiet.opensong"), "<song/>");
    await writeFile(join(dir, "quiet.xml"), "<song/>");
    const repo = await openWorkingCopy(dir, { init: true });
    const { url, close } = await startReadApiServer(
      createReadApi(new Map([["choir", repo]])),
    );
    const head = await repo.head();

    try {
      for (const path of ["quiet.opensong", "quiet.xml"]) {
        const current = await fetch(`${url}/api/libraries/choir/files/${path}`);
        expect(current.headers.get("content-type")).toBe(
          "text/plain; charset=utf-8",
        );
        expect(current.headers.get("x-content-type-options")).toBe("nosniff");

        const pinnedUrl = `${url}/api/libraries/choir/at/${head}/${path}`;
        const notModified = await fetch(pinnedUrl, {
          headers: { "If-None-Match": `"${head}"` },
        });
        expect(notModified.status).toBe(304);
        expect(notModified.headers.get("x-content-type-options")).toBe(
          "nosniff",
        );
      }
    } finally {
      await close();
    }
  });

  it("initializes standalone working copies inside parent repositories", async () => {
    const parent = await tempDir();
    await exec("git", ["init", "-b", "main", parent]);
    await writeFile(join(parent, "parent.txt"), "parent");
    await exec("git", ["-C", parent, "add", "parent.txt"]);
    await exec("git", [
      "-C",
      parent,
      "-c",
      "user.name=Parent",
      "-c",
      "user.email=parent@example.test",
      "commit",
      "-m",
      "Parent",
    ]);
    const parentHead = (
      await exec("git", ["-C", parent, "rev-parse", "HEAD"])
    ).stdout.trim();
    const libraryDir = join(parent, "data", "libraries", "choir");
    await mkdir(libraryDir, { recursive: true });
    await writeFile(join(libraryDir, "song.cho"), "song");

    const library = await openWorkingCopy(libraryDir, {
      init: true,
      standalone: true,
    });

    expect(library.dir).toBe(libraryDir);
    expect(
      (
        await exec("git", ["-C", libraryDir, "rev-parse", "--show-toplevel"])
      ).stdout.trim(),
    ).toBe(libraryDir);
    expect(await readFile(join(libraryDir, ".git", "HEAD"), "utf8")).toContain(
      "refs/heads/main",
    );
    await library.commitChanges([{ path: "song.cho", content: "updated" }], {
      message: "Update song",
      author: { name: "Tester", email: "tester@example.test" },
    });
    expect(
      (await exec("git", ["-C", parent, "rev-parse", "HEAD"])).stdout.trim(),
    ).toBe(parentHead);
  });

  it.skipIf(process.platform === "win32")(
    "preserves trailing spaces in the repository path",
    async () => {
      const parent = await tempDir();
      const dir = join(parent, "repository ");
      await mkdir(dir);
      await writeFile(join(dir, "song.cho"), "trailing space");

      const repo = await openWorkingCopy(dir, { init: true });

      expect((await repo.readFile("song.cho")).toString()).toBe(
        "trailing space",
      );
    },
  );

  it("initializes, reads, lists and commits only guarded paths", async () => {
    const dir = await tempDir();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "song.cho"), "{title: Song}\n");
    const repo = await openWorkingCopy(dir, { init: true });
    const base = await repo.head();
    expect(await repo.readFile("song.cho")).toEqual(
      Buffer.from("{title: Song}\n"),
    );
    expect(await repo.listFiles()).toMatchObject([
      { path: "song.cho", size: 14 },
    ]);
    const commit = await repo.commitChanges(
      [{ path: "song.cho", content: "updated" }],
      {
        message: "Update song.cho",
        author: { name: "Tester", email: "tester@example.test" },
      },
      { baseCommit: base },
    );
    expect(commit).not.toBe(base);
    expect((await repo.readFile("song.cho")).toString()).toBe("updated");
    await expect(repo.readFile("../outside")).rejects.toThrow("Unsafe");
    await expect(repo.readFile(".GIT/config")).rejects.toThrow("Unsafe");
    await expect(repo.readFile("a/.Git/x")).rejects.toThrow("Unsafe");
  });

  it("batches SHA-256 calculation for a library with 200 files", async () => {
    const dir = await tempDir();
    const expected = new Map<string, string>();
    await mkdir(join(dir, "songs"), { recursive: true });
    for (let index = 0; index < 200; index++) {
      const path = `songs/song-${index}.cho`;
      const content = `song ${index}\n`;
      await writeFile(join(dir, path), content);
      expected.set(path, createHash("sha256").update(content).digest("hex"));
    }
    const repo = await openWorkingCopy(dir, { init: true });
    const [files, concurrentFiles] = await Promise.all([
      repo.listFiles(),
      repo.listFiles(),
    ]);
    expect(files).toHaveLength(200);
    expect(concurrentFiles).toEqual(files);
    for (const file of files) expect(file.sha256).toBe(expected.get(file.path));
  });

  it("keeps cached immutable listings isolated from caller mutations", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "song");
    const repo = await openWorkingCopy(dir, { init: true });
    const commit = await repo.head();

    const first = await repo.listFiles(commit);
    first.splice(0);
    first.push({ path: "wrong.cho", size: 0, sha256: "wrong" });

    expect(await repo.listFiles(commit)).toMatchObject([{ path: "song.cho" }]);
  });

  it("reports missing files and unknown commits as not found", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "song");
    const repo = await openWorkingCopy(dir, { init: true });
    await expect(repo.readFile("missing.cho")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      repo.readFile("song.cho", "0".repeat(40)),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("skips unservable filenames and accepts drive-relative filenames", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "D: Morning.cho"), "valid");
    await writeFile(join(dir, "bad\\name.cho"), "invalid");
    const repo = await openWorkingCopy(dir, { init: true });

    expect((await repo.readFile("D: Morning.cho")).toString()).toBe("valid");
    await expect(repo.readFile("C:/foo")).rejects.toThrow(
      "Invalid repository path",
    );
    await expect(repo.readFile("bad\\name.cho")).rejects.toThrow(
      "Invalid repository path",
    );
    expect((await repo.listFiles()).map(({ path }) => path)).toEqual([
      "D: Morning.cho",
    ]);
  });

  it("skips committed filenames that are not valid UTF-8", async ({ skip }) => {
    if (process.platform === "win32") skip();
    const dir = await tempDir();
    const rawPath = Buffer.concat([
      Buffer.from(dir),
      Buffer.from("/bad-"),
      Buffer.from([0xff]),
      Buffer.from(".cho"),
    ]);
    try {
      await writeFile(rawPath, "invalid name");
    } catch {
      skip();
    }
    await writeFile(join(dir, "valid.cho"), "valid name");
    const repo = await openWorkingCopy(dir, { init: true });

    expect((await repo.listFiles()).map(({ path }) => path)).toEqual([
      "valid.cho",
    ]);
  });

  it("creates and deletes filenames literally despite Git pathspec syntax", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "initial.cho"), "initial");
    const repo = await openWorkingCopy(dir, { init: true });
    const paths = [":(rehearsal).cho", "D: Morning.cho"];
    const author = { name: "Tester", email: "tester@example.test" };
    const createdHead = await repo.commitChanges(
      paths.map((path) => ({ path, content: `content for ${path}` })),
      { message: "Add literal filenames", author },
      { baseCommit: await repo.head() },
    );

    for (const path of paths)
      expect((await repo.readFile(path)).toString()).toBe(
        `content for ${path}`,
      );
    const createdPaths = (await repo.listFiles()).map(({ path }) => path);
    expect(createdPaths).toHaveLength(3);
    expect(createdPaths).toEqual(
      expect.arrayContaining([...paths, "initial.cho"]),
    );

    await repo.commitChanges(
      paths.map((path) => ({ path, content: null })),
      { message: "Delete literal filenames", author },
      { baseCommit: createdHead },
    );
    for (const path of paths)
      await expect(repo.readFile(path)).rejects.toBeInstanceOf(NotFoundError);
    expect((await repo.listFiles()).map(({ path }) => path)).toEqual([
      "initial.cho",
    ]);
  });

  it("reads multi-megabyte blobs without execFile output limits", async () => {
    const dir = await tempDir();
    const content = Buffer.alloc(3 * 1024 * 1024, 0x61);
    await writeFile(join(dir, "large.bin"), content);
    const repo = await openWorkingCopy(dir, { init: true });

    expect(await repo.readFile("large.bin")).toEqual(content);
  });

  it("replaces tracked files without modifying outside hard links", async () => {
    const dir = await tempDir();
    const outsidePath = `${dir}-outside.cho`;
    directories.push(outsidePath);
    await writeFile(join(dir, "song.cho"), "original");
    await link(join(dir, "song.cho"), outsidePath);
    const repo = await openWorkingCopy(dir, { init: true });

    await repo.commitChanges(
      [{ path: "song.cho", content: "replacement" }],
      {
        message: "Replace hard-linked song",
        author: { name: "Tester", email: "tester@example.test" },
      },
      { baseCommit: await repo.head() },
    );

    expect((await repo.readFile("song.cho")).toString()).toBe("replacement");
    expect(await readFile(outsidePath, "utf8")).toBe("original");
  });

  it.skipIf(process.platform === "win32")(
    "preserves the mode of a replaced file despite the process umask",
    async () => {
      const originalUmask = process.umask(0o022);
      try {
        const dir = await tempDir();
        const songPath = join(dir, "song.cho");
        await writeFile(songPath, "original", { mode: 0o664 });
        await chmod(songPath, 0o664);
        expect((await stat(songPath)).mode & 0o7777).toBe(0o664);
        const repo = await openWorkingCopy(dir, { init: true });

        await repo.commitChanges(
          [{ path: "song.cho", content: "replacement" }],
          {
            message: "Replace song",
            author: { name: "Tester", email: "tester@example.test" },
          },
          { baseCommit: await repo.head() },
        );

        expect((await stat(songPath)).mode & 0o7777).toBe(0o664);
      } finally {
        process.umask(originalUmask);
      }
    },
  );

  it("scopes a working copy opened in a repository subfolder", async () => {
    const dir = await tempDir();
    const libraryDir = join(dir, "songs");
    await mkdir(libraryDir, { recursive: true });
    await writeFile(join(libraryDir, "song.cho"), "song");
    await writeFile(join(dir, "secret.txt"), "secret");
    const root = await openWorkingCopy(dir, { init: true });
    const library = await openWorkingCopy(libraryDir);

    expect(library.dir).toBe(libraryDir);
    expect((await library.listFiles()).map(({ path }) => path)).toEqual([
      "song.cho",
    ]);
    const libraryCommit = await root.head();
    expect(
      (await library.listFiles(libraryCommit)).map(({ path }) => path),
    ).toEqual(["song.cho"]);
    expect((await library.readFile("song.cho")).toString()).toBe("song");
    expect((await library.readFile("song.cho", libraryCommit)).toString()).toBe(
      "song",
    );
    await expect(library.readFile("secret.txt")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      library.readFile("secret.txt", libraryCommit),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(library.readFile("../secret.txt")).rejects.toThrow("Unsafe");
    await expect(
      library.commitChanges([{ path: "../secret.txt", content: "overwrite" }], {
        message: "Write outside the library",
        author: { name: "Tester", email: "tester@example.test" },
      }),
    ).rejects.toThrow("Unsafe");
    expect(await readFile(join(dir, "secret.txt"), "utf8")).toBe("secret");
    await library.commitChanges([{ path: "song.cho", content: "updated" }], {
      message: "Update song",
      author: { name: "Tester", email: "tester@example.test" },
    });

    expect(await readFile(join(dir, "secret.txt"), "utf8")).toBe("secret");
    expect((await root.readFile("songs/song.cho")).toString()).toBe("updated");
  });

  it("does not read blobs outside a subfolder library", async () => {
    const dir = await tempDir();
    const libraryDir = join(dir, "songs");
    await mkdir(libraryDir);
    await writeFile(join(libraryDir, "song.cho"), "song");
    await writeFile(join(dir, "secret.txt"), "secret");
    await openWorkingCopy(dir, { init: true });

    const objectId = (
      await exec("git", ["-C", dir, "rev-parse", "HEAD:secret.txt"])
    ).stdout.trim();
    const objectPath = join(
      dir,
      ".git",
      "objects",
      objectId.slice(0, 2),
      objectId.slice(2),
    );
    await chmod(objectPath, 0o644);
    await writeFile(objectPath, "corrupt");

    const library = await openWorkingCopy(libraryDir);
    expect(await library.listFiles()).toMatchObject([{ path: "song.cho" }]);
  });

  it("initializes only the library prefix when the repository has no commits", async () => {
    const dir = await tempDir();
    await exec("git", ["init", "-b", "main", dir]);
    const libraryDir = join(dir, "songs");
    await mkdir(libraryDir);
    await writeFile(join(libraryDir, "song.cho"), "song");
    await writeFile(join(dir, "secret.txt"), "secret");

    const library = await openWorkingCopy(libraryDir, { init: true });
    expect((await library.listFiles()).map(({ path }) => path)).toEqual([
      "song.cho",
    ]);
    const committed = await exec("git", [
      "-C",
      dir,
      "ls-tree",
      "--name-only",
      "-r",
      "HEAD",
    ]);
    expect(committed.stdout.trim()).toBe("songs/song.cho");
    const status = await exec("git", ["-C", dir, "status", "--porcelain"]);
    expect(status.stdout.trim()).toBe("?? secret.txt");
  });

  it("detects stale base commits and dirty worktree paths", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "initial");
    const repo = await openWorkingCopy(dir, { init: true });
    const base = await repo.head();
    await repo.commitChanges([{ path: "song.cho", content: "server edit" }], {
      message: "server edit",
      author: { name: "Tester", email: "tester@example.test" },
    });
    await expect(
      repo.commitChanges(
        [{ path: "song.cho", content: "stale" }],
        {
          message: "stale",
          author: { name: "Tester", email: "tester@example.test" },
        },
        { baseCommit: base },
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    await writeFile(join(dir, "song.cho"), "external edit");
    await expect(
      repo.commitChanges([{ path: "song.cho", content: "overwrite" }], {
        message: "overwrite",
        author: { name: "Tester", email: "tester@example.test" },
      }),
    ).rejects.toBeInstanceOf(DirtyError);
  });

  it("reports a stale deletion conflict before the file is missing", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "initial");
    const repo = await openWorkingCopy(dir, { init: true });
    const base = await repo.head();
    const options = {
      message: "delete song",
      author: { name: "Tester", email: "tester@example.test" },
    };
    await repo.commitChanges([{ path: "song.cho", content: null }], options, {
      baseCommit: base,
    });
    const head = await repo.head();

    await expect(
      repo.commitChanges([{ path: "song.cho", content: null }], options, {
        baseCommit: base,
      }),
    ).rejects.toMatchObject({ name: "ConflictError", head });
  });

  it("restores changed paths after a pre-commit hook fails", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "initial");
    const repo = await openWorkingCopy(dir, { init: true });
    const initialHead = await repo.head();
    const hookPath = join(dir, ".git", "hooks", "pre-commit");
    await writeFile(hookPath, "#!/bin/sh\nexit 1\n");
    await chmod(hookPath, 0o755);
    const changes = [
      { path: "song.cho", content: "replacement" },
      { path: "new.cho", content: "new file" },
    ];
    const options = {
      message: "replacement",
      author: { name: "Tester", email: "tester@example.test" },
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(repo.commitChanges(changes, options)).rejects.toBeInstanceOf(
        GitError,
      );
      expect(await readFile(join(dir, "song.cho"), "utf8")).toBe("initial");
      expect(
        (
          await exec("git", [
            "-C",
            dir,
            "status",
            "--porcelain",
            "--",
            "song.cho",
          ])
        ).stdout.trim(),
      ).toBe("");
      expect(await repo.head()).toBe(initialHead);
      await expect(readFile(join(dir, "new.cho"))).rejects.toThrow();
    }
  });

  it("protects a hooks directory configured after opening the working copy", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "song");
    const repo = await openWorkingCopy(dir, { init: true });
    await exec("git", ["-C", dir, "config", "core.hooksPath", "hooks"]);

    await expect(
      repo.commitChanges(
        [{ path: "hooks/pre-commit", content: "#!/bin/sh\n" }],
        {
          message: "Write hook",
          author: { name: "Tester", email: "tester@example.test" },
        },
      ),
    ).rejects.toBeInstanceOf(ProtectedPathError);
    await expect(readFile(join(dir, "hooks", "pre-commit"))).rejects.toThrow();
  });

  it("rejects changes to directories present on disk or in HEAD", async () => {
    const dir = await tempDir();
    const folder = join(dir, "folder");
    await mkdir(folder);
    await writeFile(join(folder, "song.cho"), "song");
    const repo = await openWorkingCopy(dir, { init: true });
    const options = {
      message: "change folder",
      author: { name: "Tester", email: "tester@example.test" },
    };

    await expect(
      repo.commitChanges([{ path: "folder", content: "file" }], options),
    ).rejects.toBeInstanceOf(IsDirectoryError);
    expect(await readFile(join(folder, "song.cho"), "utf8")).toBe("song");

    await rm(folder, { recursive: true });
    await expect(
      repo.commitChanges([{ path: "folder", content: null }], options),
    ).rejects.toBeInstanceOf(IsDirectoryError);
  });

  it("reflects a push from another clone through updateInstead", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "before");
    const repo = await openWorkingCopy(dir, { init: true });
    const clone = `${dir}-clone`;
    directories.push(clone);
    await exec("git", ["clone", dir, clone]);
    await exec("git", ["-C", clone, "config", "user.name", "Clone"]);
    await exec("git", [
      "-C",
      clone,
      "config",
      "user.email",
      "clone@example.test",
    ]);
    await writeFile(join(clone, "song.cho"), "after");
    await exec("git", ["-C", clone, "commit", "-am", "external update"]);
    await exec("git", ["-C", clone, "push", "origin", "main"]);
    expect(await repo.head()).not.toBe("");
    expect((await readFile(join(dir, "song.cho"))).toString()).toBe("after");
  });

  it("supports SHA-256 object ids in refs and optimistic commits", async () => {
    const dir = await tempDir();
    await exec("git", ["init", "--object-format=sha256", "-b", "main", dir]);
    await writeFile(join(dir, "song.cho"), "initial");
    await exec("git", [
      "-C",
      dir,
      "-c",
      "user.name=Tester",
      "-c",
      "user.email=tester@example.test",
      "add",
      "-A",
    ]);
    await exec("git", [
      "-C",
      dir,
      "-c",
      "user.name=Tester",
      "-c",
      "user.email=tester@example.test",
      "commit",
      "-m",
      "initial",
    ]);
    const repo = await openWorkingCopy(dir);
    const base = await repo.head();
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect((await repo.listFiles(base))[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const commit = await repo.commitChanges(
      [{ path: "song.cho", content: "updated" }],
      {
        message: "update",
        author: { name: "Tester", email: "tester@example.test" },
      },
      { baseCommit: base },
    );
    expect(commit).toMatch(/^[0-9a-f]{64}$/);
    await expect(repo.readFile("song.cho", "abcd")).rejects.toThrow(
      "Invalid commit reference",
    );
  });

  it("creates an initial commit for an empty working copy when requested", async () => {
    const dir = await tempDir();
    await exec("git", ["init", "-b", "main", dir]);
    const repo = await openWorkingCopy(dir, { init: true });
    expect(await repo.head()).toMatch(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
    expect(await repo.listFiles()).toEqual([]);
  });

  it("reports commits made before the first watch interval", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "initial");
    const repo = await openWorkingCopy(dir, { init: true });
    let resolveChange!: (head: string) => void;
    let rejectChange!: (error: Error) => void;
    let timeout!: ReturnType<typeof setTimeout>;
    const changed = new Promise<string>((resolvePromise, rejectPromise) => {
      resolveChange = resolvePromise;
      rejectChange = rejectPromise;
      timeout = setTimeout(
        () =>
          rejectChange(new Error("Timed out waiting for the watched commit")),
        7_000,
      );
    });
    let stop: (() => void) | undefined;
    try {
      stop = await repo.watch((head) => {
        clearTimeout(timeout);
        resolveChange(head);
      });
      const commit = await repo.commitChanges(
        [{ path: "song.cho", content: "updated" }],
        {
          message: "Update song",
          author: { name: "Tester", email: "tester@example.test" },
        },
      );
      await expect(changed).resolves.toBe(commit);
    } finally {
      clearTimeout(timeout);
      stop?.();
    }
  }, 8_000);

  it("serves smart-HTTP clone, push, onPushComplete, and denies non-fast-forward & branch deletes", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "{title: Initial}\n");
    const repo = await openWorkingCopy(dir, { init: true });
    let allowPush = true;
    let allowForcePush = false;
    let pushCompleted = 0;

    const server = createHttpServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/repo/")) {
        void handleSmartHttp(dir, req, res, {
          subPath: url.pathname.slice("/repo/".length),
          allowPush,
          allowForcePush,
          onPushComplete: () => {
            pushCompleted += 1;
          },
        }).then((handled) => {
          if (!handled && !res.headersSent) res.writeHead(404).end();
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const remoteUrl = `http://127.0.0.1:${port}/repo`;

    try {
      const clone = `${dir}-smart-clone`;
      directories.push(clone);
      await exec("git", ["clone", remoteUrl, clone]);
      expect(await readFile(join(clone, "song.cho"), "utf8")).toBe(
        "{title: Initial}\n",
      );

      await exec("git", ["-C", clone, "config", "user.name", "Tester"]);
      await exec("git", [
        "-C",
        clone,
        "config",
        "user.email",
        "tester@example.test",
      ]);

      // Push blocked when allowPush=false
      allowPush = false;
      await writeFile(join(clone, "song.cho"), "{title: Updated}\n");
      await exec("git", ["-C", clone, "commit", "-am", "update song"]);
      await expect(
        exec("git", ["-C", clone, "push", "origin", "main"]),
      ).rejects.toThrow();
      expect(pushCompleted).toBe(0);

      // Push succeeds when allowPush=true
      allowPush = true;
      await exec("git", ["-C", clone, "push", "origin", "main"]);
      expect(pushCompleted).toBe(1);
      expect(await readFile(join(dir, "song.cho"), "utf8")).toBe(
        "{title: Updated}\n",
      );

      // Non-fast-forward force push is rejected
      await exec("git", ["-C", clone, "reset", "--hard", "HEAD~1"]);
      await writeFile(join(clone, "song.cho"), "{title: Diverged}\n");
      await exec("git", ["-C", clone, "commit", "-am", "diverged"]);
      await expect(
        exec("git", ["-C", clone, "push", "--force", "origin", "main"]),
      ).rejects.toThrow();
      expect(await readFile(join(dir, "song.cho"), "utf8")).toBe(
        "{title: Updated}\n",
      );

      // Non-fast-forward force push succeeds only when explicitly allowed
      allowForcePush = true;
      const completionsBeforeForce = pushCompleted;
      await exec("git", ["-C", clone, "push", "--force", "origin", "main"]);
      expect(pushCompleted).toBe(completionsBeforeForce + 1);
      expect(await readFile(join(dir, "song.cho"), "utf8")).toBe(
        "{title: Diverged}\n",
      );

      // Branch delete is rejected
      await exec("git", ["-C", clone, "checkout", "-b", "temp"]);
      await exec("git", ["-C", clone, "push", "origin", "temp"]);
      await expect(
        exec("git", ["-C", clone, "push", "origin", "--delete", "temp"]),
      ).rejects.toThrow();
      expect(await repo.head()).toMatch(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("releases the repo lock and skips onPushComplete when git-receive-pack is aborted mid-stream", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "song.cho"), "{title: Initial}\n");
    const repo = await openWorkingCopy(dir, { init: true });
    let pushCompleted = 0;
    let handlerErrors = 0;
    let receivePackSettled!: () => void;
    const receivePackDone = new Promise<void>((resolve) => {
      receivePackSettled = resolve;
    });

    const server = createHttpServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/repo/")) {
        const subPath = url.pathname.slice("/repo/".length);
        void handleSmartHttp(dir, req, res, {
          subPath,
          allowPush: true,
          onPushComplete: () => {
            pushCompleted += 1;
          },
        })
          .then((handled) => {
            if (!handled && !res.headersSent) res.writeHead(404).end();
          })
          .catch(() => {
            handlerErrors += 1;
          })
          .finally(() => {
            if (subPath === "git-receive-pack") receivePackSettled();
          });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const remoteUrl = `http://127.0.0.1:${port}/repo`;

    try {
      // Send a partial git-receive-pack request and abruptly close the socket.
      const abortedReq = httpRequest({
        hostname: "127.0.0.1",
        port,
        path: "/repo/git-receive-pack",
        method: "POST",
        headers: {
          "Content-Type": "application/x-git-receive-pack-request",
          "Transfer-Encoding": "chunked",
        },
      });
      abortedReq.on("error", () => undefined);
      // Partial pkt-line header that leaves git-receive-pack waiting for more input.
      abortedReq.write("0064");
      await new Promise((resolve) => setTimeout(resolve, 150));
      abortedReq.destroy();

      await receivePackDone;
      expect(pushCompleted).toBe(0);
      expect(handlerErrors).toBe(0);

      // Repo lock must be released: a subsequent working-copy commit and real git push succeed.
      await repo.commitChanges(
        [{ path: "song.cho", content: "{title: After Abort}\n" }],
        {
          message: "Commit after aborted push",
          author: { name: "Tester", email: "tester@example.test" },
        },
      );

      const clone = `${dir}-after-abort-clone`;
      directories.push(clone);
      await exec("git", ["clone", remoteUrl, clone]);
      await exec("git", ["-C", clone, "config", "user.name", "Tester"]);
      await exec("git", [
        "-C",
        clone,
        "config",
        "user.email",
        "tester@example.test",
      ]);
      await writeFile(join(clone, "song.cho"), "{title: Pushed After Abort}\n");
      await exec("git", ["-C", clone, "commit", "-am", "push after abort"]);
      await exec("git", ["-C", clone, "push", "origin", "main"]);
      expect(pushCompleted).toBe(1);
      expect(await readFile(join(dir, "song.cho"), "utf8")).toBe(
        "{title: Pushed After Abort}\n",
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does not interpret a dash-leading peer URL as a Git option", async () => {
    const dir = await tempDir();
    await openWorkingCopy(dir, { init: true });
    const marker = join(dir, "upload-pack-executed");
    const script = join(dir, "upload-pack.sh");
    await writeFile(script, `#!/bin/sh\necho executed > "${marker}"\n`);
    await chmod(script, 0o755);

    await expect(
      syncRepoWithRemote(dir, {
        remoteUrl: `--upload-pack=${script}`,
        peerId: "malicious",
      }),
    ).rejects.toThrow();
    await expect(stat(marker)).rejects.toThrow();
  });

  it("lists LFS pointers reachable from HEAD including history and supports incremental sinceCommit", async () => {
    const dir = await tempDir();
    const repo = await openWorkingCopy(dir, { init: true });
    const oidA = "a".repeat(64);
    const oidB = "b".repeat(64);
    const oidC = "c".repeat(64);
    const pointerText = (oid: string, size: number) =>
      `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${size}\n`;
    const parsePointer = (bytes: Uint8Array) => {
      const text = Buffer.from(bytes).toString("utf8");
      const match =
        /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([0-9a-f]{64})\nsize (\d+)\n$/u.exec(
          text,
        );
      return match ? { oid: match[1]!, size: Number(match[2]) } : undefined;
    };
    const author = { name: "Tester", email: "tester@example.test" };

    const c1 = await repo.commitChanges(
      [
        { path: "track.mp3", content: pointerText(oidA, 1234) },
        { path: "song.cho", content: "{title: Song}\n" },
        { path: "large.txt", content: "x".repeat(2048) },
      ],
      { message: "add track v1", author },
    );
    // Replace track.mp3 and add a duplicate pointer to oidA
    await repo.commitChanges(
      [
        { path: "track.mp3", content: pointerText(oidB, 5678) },
        { path: "copy.mp3", content: pointerText(oidA, 1234) },
      ],
      { message: "replace track with v2", author },
    );
    // Delete copy.mp3 and add track2.mp3
    await repo.commitChanges(
      [
        { path: "copy.mp3", content: null },
        { path: "track2.mp3", content: pointerText(oidC, 42) },
      ],
      { message: "delete copy, add track2", author },
    );

    const all = await listReachableLfsPointers(dir, parsePointer);
    expect(all.sort((x, y) => x.oid.localeCompare(y.oid))).toEqual([
      { oid: oidA, size: 1234 },
      { oid: oidB, size: 5678 },
      { oid: oidC, size: 42 },
    ]);

    const incremental = await listReachableLfsPointers(dir, parsePointer, {
      sinceCommit: c1,
    });
    expect(incremental.sort((x, y) => x.oid.localeCompare(y.oid))).toEqual([
      { oid: oidB, size: 5678 },
      { oid: oidC, size: 42 },
    ]);
  });
});
