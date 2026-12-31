import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ensureGitattributesLfs,
  formatLfsPointer,
  isLfsOid,
  LFS_MEDIA_TYPE,
  LFS_POINTER_VERSION,
  parseLfsPointer,
} from "../src/index.js";
import { LfsBlobCache } from "../src/client.js";
import {
  handleLfsHttp,
  LfsIntegrityError,
  LfsObjectTooLargeError,
  openLfsStore,
  pullLfsObjects,
  pushLfsObjects,
} from "../src/server.js";

const dirs: string[] = [];

async function tempDir(prefix = "musicociel-git-lfs-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

describe("@musicociel/git-lfs pointer & gitattributes utilities", () => {
  it("parses and formats valid Git LFS v1 pointers", () => {
    const oid = sha256Hex("hello audio");
    const formatted = formatLfsPointer({ oid, size: 11 });
    expect(formatted).toBe(
      `version ${LFS_POINTER_VERSION}\noid sha256:${oid}\nsize 11\n`,
    );
    expect(parseLfsPointer(formatted)).toEqual({ oid, size: 11 });
    expect(parseLfsPointer(Buffer.from(formatted))).toEqual({ oid, size: 11 });
    expect(
      parseLfsPointer(
        `version ${LFS_POINTER_VERSION}\next-0-foo bar\noid sha256:${oid}\nsize 0\n`,
      ),
    ).toEqual({ oid, size: 0 });
  });

  it("rejects malformed or non-pointer inputs", () => {
    const oid = sha256Hex("x");
    expect(parseLfsPointer("")).toBeUndefined();
    expect(parseLfsPointer("{title: Amazing Grace}\n")).toBeUndefined();
    expect(parseLfsPointer(new Uint8Array([0, 1, 2]))).toBeUndefined();
    expect(
      parseLfsPointer(
        `version ${LFS_POINTER_VERSION}\r\noid sha256:${oid}\r\nsize 1\r\n`,
      ),
    ).toBeUndefined();
    expect(
      parseLfsPointer(
        `version ${LFS_POINTER_VERSION}\noid sha256:not-a-hash\nsize 1\n`,
      ),
    ).toBeUndefined();
    expect(
      parseLfsPointer(
        `version ${LFS_POINTER_VERSION}\noid sha256:${oid}\nsize -5\n`,
      ),
    ).toBeUndefined();
    expect(
      parseLfsPointer(
        `version ${LFS_POINTER_VERSION}\noid sha256:${oid}\nsize 1\nunknown key\n`,
      ),
    ).toBeUndefined();
    expect(isLfsOid(oid)).toBe(true);
    expect(isLfsOid("ABC")).toBe(false);
  });

  it("ensures LFS patterns in .gitattributes without duplicating", () => {
    const first = ensureGitattributesLfs(undefined, ["*.opus", "*.mp3"]);
    expect(first.changed).toBe(true);
    expect(first.content).toBe(
      "*.opus filter=lfs diff=lfs merge=lfs -text\n*.mp3 filter=lfs diff=lfs merge=lfs -text\n",
    );

    const second = ensureGitattributesLfs(first.content, ["*.opus", "*.wav"]);
    expect(second.changed).toBe(true);
    expect(second.content).toBe(
      "*.opus filter=lfs diff=lfs merge=lfs -text\n*.mp3 filter=lfs diff=lfs merge=lfs -text\n*.wav filter=lfs diff=lfs merge=lfs -text\n",
    );

    const third = ensureGitattributesLfs(second.content, ["*.opus", "*.wav"]);
    expect(third.changed).toBe(false);
    expect(third.content).toBe(second.content);
  });
});

describe("@musicociel/git-lfs/server store and HTTP handler", () => {
  it("stores, verifies, and rejects oversized or corrupted objects", async () => {
    const dir = await tempDir();
    const store = await openLfsStore(dir, { maxObjectBytes: 32 });
    const data = Buffer.from("0123456789abcdef");
    const oid = sha256Hex(data);

    const stored = await store.writeBuffer(data, {
      expectedOid: oid,
      expectedSize: data.byteLength,
    });
    expect(stored).toEqual({ oid, size: data.byteLength });
    expect(await store.has(oid)).toBe(true);
    expect(await store.stat(oid)).toEqual({ oid, size: data.byteLength });

    // Idempotent re-write succeeds
    await expect(
      store.writeBuffer(data, { expectedOid: oid }),
    ).resolves.toEqual({ oid, size: data.byteLength });

    // Oversized rejected and temp dir cleaned
    await expect(store.writeBuffer(Buffer.alloc(40, 1))).rejects.toThrow(
      LfsObjectTooLargeError,
    );

    // Hash mismatch rejected
    await expect(
      store.writeBuffer(Buffer.from("wrong"), { expectedOid: oid }),
    ).rejects.toThrow(LfsIntegrityError);

    expect(await readdir(join(dir, ".tmp"))).toEqual([]);
  });

  it("handles LFS batch API, upload, verify, download, Range, ETag, and auth", async () => {
    const dir = await tempDir();
    const store = await openLfsStore(dir, { maxObjectBytes: 64 });
    let canDownload = true;
    let canUpload = true;
    let unauthorizedOnDenied = false;

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const prefix = "/git/hymns/info/lfs/";
      if (!url.pathname.startsWith(prefix)) {
        res.writeHead(404).end();
        return;
      }
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      void handleLfsHttp(store, req, res, {
        subPath: url.pathname.slice(prefix.length),
        baseUrl: `http://127.0.0.1:${port}/git/hymns/info/lfs`,
        canDownload,
        canUpload,
        unauthorizedOnDenied,
      }).then((handled) => {
        if (!handled) res.writeHead(404).end();
      });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const lfsBase = `http://127.0.0.1:${port}/git/hymns/info/lfs`;

    try {
      const payload = Buffer.from("abcdefghijklmnopqrstuvwxyz");
      const oid = sha256Hex(payload);

      // 1. Batch upload request
      const batchUp = await fetch(`${lfsBase}/objects/batch`, {
        method: "POST",
        headers: {
          "Content-Type": LFS_MEDIA_TYPE,
          Accept: LFS_MEDIA_TYPE,
          Authorization: "Bearer test-token",
        },
        body: JSON.stringify({
          operation: "upload",
          transfers: ["basic"],
          objects: [
            { oid, size: payload.byteLength },
            { oid: sha256Hex("too-big"), size: 100 },
          ],
        }),
      });
      expect(batchUp.status).toBe(200);
      expect(batchUp.headers.get("content-type")).toBe(LFS_MEDIA_TYPE);
      const batchUpJson = (await batchUp.json()) as {
        transfer: string;
        objects: Array<{
          oid: string;
          actions?: {
            upload?: { href: string; header?: Record<string, string> };
            verify?: { href: string; header?: Record<string, string> };
          };
          error?: { code: number };
        }>;
      };
      expect(batchUpJson.transfer).toBe("basic");
      expect(batchUpJson.objects[0]?.actions?.upload?.href).toBe(
        `${lfsBase}/objects/${oid}`,
      );
      expect(batchUpJson.objects[0]?.actions?.upload?.header).toEqual({
        Authorization: "Bearer test-token",
      });
      expect(batchUpJson.objects[1]?.error?.code).toBe(422);

      // 2. Upload with wrong hash -> 422
      const badPut = await fetch(`${lfsBase}/objects/${oid}`, {
        method: "PUT",
        body: Buffer.from("corrupted"),
      });
      expect(badPut.status).toBe(422);

      // 3. Upload valid object + verify
      const putRes = await fetch(
        batchUpJson.objects[0]!.actions!.upload!.href,
        {
          method: "PUT",
          body: payload,
        },
      );
      expect(putRes.status).toBe(200);

      const verifyRes = await fetch(
        batchUpJson.objects[0]!.actions!.verify!.href,
        {
          method: "POST",
          headers: { "Content-Type": LFS_MEDIA_TYPE },
          body: JSON.stringify({ oid, size: payload.byteLength }),
        },
      );
      expect(verifyRes.status).toBe(200);

      // 4. Re-request upload batch -> no actions (already exists)
      const batchUpAgain = await fetch(`${lfsBase}/objects/batch`, {
        method: "POST",
        headers: { "Content-Type": LFS_MEDIA_TYPE },
        body: JSON.stringify({
          operation: "upload",
          objects: [{ oid, size: payload.byteLength }],
        }),
      });
      const batchUpAgainJson = (await batchUpAgain.json()) as {
        objects: Array<{ actions?: unknown }>;
      };
      expect(batchUpAgainJson.objects[0]?.actions).toBeUndefined();

      // 5. Batch download (existing + missing)
      const missingOid = sha256Hex("missing");
      const batchDown = await fetch(`${lfsBase}/objects/batch`, {
        method: "POST",
        headers: { "Content-Type": LFS_MEDIA_TYPE },
        body: JSON.stringify({
          operation: "download",
          objects: [
            { oid, size: payload.byteLength },
            { oid: missingOid, size: 7 },
          ],
        }),
      });
      const batchDownJson = (await batchDown.json()) as {
        objects: Array<{
          actions?: { download?: { href: string } };
          error?: { code: number };
        }>;
      };
      expect(batchDownJson.objects[0]?.actions?.download?.href).toBe(
        `${lfsBase}/objects/${oid}`,
      );
      expect(batchDownJson.objects[1]?.error?.code).toBe(404);

      // 6. Full GET, HEAD, 304 ETag, 206 Range, 416 invalid Range
      const getRes = await fetch(`${lfsBase}/objects/${oid}`);
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get("accept-ranges")).toBe("bytes");
      expect(Buffer.from(await getRes.arrayBuffer()).toString()).toBe(
        payload.toString(),
      );
      const etag = getRes.headers.get("etag")!;

      const headRes = await fetch(`${lfsBase}/objects/${oid}`, {
        method: "HEAD",
      });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-length")).toBe(
        String(payload.byteLength),
      );

      const notModRes = await fetch(`${lfsBase}/objects/${oid}`, {
        headers: { "If-None-Match": etag },
      });
      expect(notModRes.status).toBe(304);

      const rangeRes = await fetch(`${lfsBase}/objects/${oid}`, {
        headers: { Range: "bytes=2-5" },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get("content-range")).toBe(
        `bytes 2-5/${payload.byteLength}`,
      );
      expect(await rangeRes.text()).toBe("cdef");

      const suffixRangeRes = await fetch(`${lfsBase}/objects/${oid}`, {
        headers: { Range: "bytes=-4" },
      });
      expect(suffixRangeRes.status).toBe(206);
      expect(await suffixRangeRes.text()).toBe("wxyz");

      const badRangeRes = await fetch(`${lfsBase}/objects/${oid}`, {
        headers: { Range: "bytes=999-1000" },
      });
      expect(badRangeRes.status).toBe(416);

      // 7. Auth denial: 403 vs 401
      canUpload = false;
      const forbiddenRes = await fetch(`${lfsBase}/objects/batch`, {
        method: "POST",
        headers: { "Content-Type": LFS_MEDIA_TYPE },
        body: JSON.stringify({
          operation: "upload",
          objects: [{ oid, size: payload.byteLength }],
        }),
      });
      expect(forbiddenRes.status).toBe(403);

      unauthorizedOnDenied = true;
      const unauthRes = await fetch(`${lfsBase}/objects/batch`, {
        method: "POST",
        headers: { "Content-Type": LFS_MEDIA_TYPE },
        body: JSON.stringify({
          operation: "upload",
          objects: [{ oid, size: payload.byteLength }],
        }),
      });
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("www-authenticate")).toContain("Basic");

      canDownload = false;
      const unauthDlRes = await fetch(`${lfsBase}/objects/${oid}`);
      expect(unauthDlRes.status).toBe(401);

      // Invalid JSON batch body must still return 401 when caller has no permissions
      const unauthInvalidJsonRes = await fetch(`${lfsBase}/objects/batch`, {
        method: "POST",
        headers: { "Content-Type": LFS_MEDIA_TYPE },
        body: "{not-json",
      });
      expect(unauthInvalidJsonRes.status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("pushes and pulls LFS objects between stores, skips existing, and reports missing/oversized", async () => {
    const remoteStore = await openLfsStore(await tempDir("lfs-remote-"), {
      maxObjectBytes: 64,
    });
    const localStore = await openLfsStore(await tempDir("lfs-local-"), {
      maxObjectBytes: 128,
    });
    const uploadedOids: string[] = [];

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.headers.authorization !== "Bearer secret-token") {
        res.writeHead(401).end();
        return;
      }
      if (!url.pathname.startsWith("/peer/lfs/")) {
        res.writeHead(404).end();
        return;
      }
      void handleLfsHttp(remoteStore, req, res, {
        subPath: url.pathname.slice("/peer/lfs/".length),
        // Intentionally point baseUrl at a different host to verify sync stays on remoteUrl.
        baseUrl: "https://wrong-host.invalid/peer/lfs",
        canDownload: true,
        canUpload: true,
        onUploadComplete: (pointer) => {
          uploadedOids.push(pointer.oid);
        },
      });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;
    const remoteUrl = `http://127.0.0.1:${port}/peer/lfs`;

    try {
      const pLocal = await localStore.writeBuffer(Buffer.from("hello local"));
      const pShared = await localStore.writeBuffer(Buffer.from("shared bytes"));
      await remoteStore.writeBuffer(Buffer.from("shared bytes"));
      const pTooBig = await localStore.writeBuffer(Buffer.alloc(80, 7));
      const pMissing = { oid: "f".repeat(64), size: 12 };

      const pushRes = await pushLfsObjects(
        localStore,
        [pLocal, pShared, pTooBig, pMissing],
        { remoteUrl, authorization: "Bearer secret-token" },
      );
      expect(pushRes.transferred).toBe(1);
      expect(pushRes.skipped).toBe(1);
      expect(pushRes.failed.map((f) => f.oid).sort()).toEqual(
        [pMissing.oid, pTooBig.oid].sort(),
      );
      expect(uploadedOids).toEqual([pLocal.oid]);
      expect(await remoteStore.has(pLocal.oid)).toBe(true);

      const pRemote = await remoteStore.writeBuffer(
        Buffer.from("hello remote"),
      );
      const pEmpty = await remoteStore.writeBuffer(Buffer.alloc(0));
      const pullRes = await pullLfsObjects(
        localStore,
        [pRemote, pEmpty, pShared, pMissing],
        { remoteUrl, authorization: "Bearer secret-token" },
      );
      expect(pullRes.transferred).toBe(2);
      expect(pullRes.skipped).toBe(1);
      expect(pullRes.failed.map((f) => f.oid)).toEqual([pMissing.oid]);
      expect(await localStore.has(pRemote.oid)).toBe(true);
      expect(await localStore.stat(pEmpty.oid)).toEqual(pEmpty);

      // Second pull with all objects present makes no transfers.
      const pullAgain = await pullLfsObjects(
        localStore,
        [pRemote, pEmpty, pShared],
        { remoteUrl, authorization: "Bearer secret-token" },
      );
      expect(pullAgain).toEqual({ transferred: 0, skipped: 3, failed: [] });

      // Pulling into a store with a smaller maxObjectBytes fails before GET.
      const tinyStore = await openLfsStore(await tempDir("lfs-tiny-"), {
        maxObjectBytes: 4,
      });
      const pullTooBig = await pullLfsObjects(tinyStore, [pRemote], {
        remoteUrl,
        authorization: "Bearer secret-token",
      });
      expect(pullTooBig.transferred).toBe(0);
      expect(pullTooBig.failed).toHaveLength(1);
      expect(pullTooBig.failed[0]?.oid).toBe(pRemote.oid);
      expect(pullTooBig.failed[0]?.message).toContain("exceeds max size");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("cancels the HTTP response body when writeStream rejects a download", async () => {
    let serverClosedStream = false;
    const expectedOid = sha256Hex(Buffer.from("abcd"));
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/lfs/objects/batch") {
        res.writeHead(200, { "Content-Type": LFS_MEDIA_TYPE });
        res.end(
          JSON.stringify({
            transfer: "basic",
            objects: [
              {
                oid: expectedOid,
                size: 4,
                actions: {
                  download: {
                    href: `http://127.0.0.1/lfs/objects/${expectedOid}`,
                  },
                },
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname === `/lfs/objects/${expectedOid}`) {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.write(Buffer.alloc(1024, 1));
        res.on("close", () => {
          serverClosedStream = true;
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;
    const store = await openLfsStore(await tempDir("lfs-cancel-"), {
      maxObjectBytes: 64,
    });
    try {
      const result = await pullLfsObjects(
        store,
        [{ oid: expectedOid, size: 4 }],
        { remoteUrl: `http://127.0.0.1:${port}/lfs` },
      );
      expect(result.transferred).toBe(0);
      expect(result.failed).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(serverClosedStream).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("@musicociel/git-lfs/client LfsBlobCache", () => {
  it("stores, retrieves, checks, and deletes blobs by oid", async () => {
    const databaseName = `test-lfs-${Date.now()}`;
    const cache = new LfsBlobCache(databaseName);
    const data = new Uint8Array([10, 20, 30, 40]);
    const oid = sha256Hex(Buffer.from(data));
    try {
      expect(await cache.has(oid)).toBe(false);
      expect(await cache.get(oid)).toBeUndefined();

      const input = new Blob([data], { type: "audio/ogg" });
      const arrayBufferSpy = vi.spyOn(input, "arrayBuffer");
      await cache.put(oid, input);
      expect(arrayBufferSpy).not.toHaveBeenCalled();

      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName, 2);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const stored = await new Promise<unknown>((resolve, reject) => {
        const transaction = database.transaction("objects", "readonly");
        const request = transaction.objectStore("objects").get(oid);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      expect((stored as { blob?: unknown }).blob).toBeInstanceOf(Blob);

      expect(await cache.has(oid)).toBe(true);
      const loaded = await cache.get(oid);
      expect(loaded).toBeDefined();
      expect(loaded?.type).toBe("audio/ogg");
      expect(new Uint8Array(await loaded!.arrayBuffer())).toEqual(data);

      await cache.delete(oid);
      expect(await cache.has(oid)).toBe(false);
    } finally {
      await cache.close();
    }
  });
});
