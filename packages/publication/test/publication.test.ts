import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildPublication } from "../src/build.js";
import { MemoryPublicationStore, syncPublication } from "../src/client.js";
import { sha256 } from "../src/sha256.js";

describe("pure TypeScript SHA-256", () => {
  it("matches the empty and abc test vectors", () => {
    expect(sha256(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("matches node:crypto for a one-megabyte buffer", () => {
    const bytes = new Uint8Array(1024 * 1024);
    for (let index = 0; index < bytes.length; index++)
      bytes[index] = index % 251;
    const expected = createHash("sha256").update(bytes).digest("hex");

    expect(sha256(bytes)).toBe(expected);
  });
});

describe("publication sync", () => {
  it("calls the injected fetcher without binding it to the options object", async () => {
    const manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      "a".repeat(40),
    );
    const requested: string[] = [];
    const fetcher = async function (this: unknown, input: RequestInfo | URL) {
      if (this !== undefined && this !== globalThis)
        throw new Error("fetcher received an unexpected receiver");
      const url = String(input);
      requested.push(url);
      return url.endsWith("publication.json")
        ? new Response(JSON.stringify(manifest))
        : new Response("song");
    } as typeof fetch;

    const result = await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store: new MemoryPublicationStore(),
    });

    expect(result.downloaded).toEqual(["a.cho"]);
    expect(requested).toHaveLength(2);
  });

  it("reports download progress as changed files complete", async () => {
    const manifest = buildPublication(
      [
        { path: "a.cho", content: "song a" },
        { path: "b.cho", content: "song b" },
      ],
      "a".repeat(40),
    );
    const progress: Array<{ done: number; total: number }> = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("publication.json"))
        return new Response(JSON.stringify(manifest));
      return new Response(url.endsWith("a.cho") ? "song a" : "song b");
    }) as typeof fetch;

    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store: new MemoryPublicationStore(),
      onProgress: (value) => progress.push(value),
    });

    expect(progress).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
  });

  it("downloads changed files only and removes obsolete entries", async () => {
    const manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      "a".repeat(40),
      { generated: "now" },
    );
    const store = new MemoryPublicationStore();
    await store.put("removed.cho", new Uint8Array([1]), "old");
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith("publication.json"))
        return new Response(JSON.stringify(manifest));
      return new Response("song");
    }) as typeof fetch;
    const result = await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/site/",
      store,
    });
    expect(result.downloaded).toEqual(["a.cho"]);
    expect(result.deleted).toEqual(["removed.cho"]);
    expect(requested).toHaveLength(2);
    expect(new TextDecoder().decode((await store.get("a.cho"))?.bytes)).toBe(
      "song",
    );
  });

  it("records each cached file's publication revision", async () => {
    const firstVersion = "a".repeat(40);
    const secondVersion = "b".repeat(40);
    let manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      firstVersion,
    );
    const store = new MemoryPublicationStore();
    let fileDownloads = 0;
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("publication.json"))
        return new Response(JSON.stringify(manifest));
      fileDownloads += 1;
      return new Response("song");
    }) as typeof fetch;

    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
    });
    expect((await store.get("a.cho"))?.version).toBe(firstVersion);

    manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      secondVersion,
    );
    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
    });

    expect((await store.get("a.cho"))?.version).toBe(secondVersion);
    expect(fileDownloads).toBe(1);
  });

  it("sends the stored version as a validator and skips synchronization on 304", async () => {
    const version = "a".repeat(40);
    const store = new MemoryPublicationStore();
    await store.putMeta("publicationVersion:v2", version);
    const inits: Array<RequestInit | undefined> = [];
    const fetcher = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      inits.push(init);
      return new Response(null, { status: 304 });
    }) as typeof fetch;

    const result = await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
    });

    expect(result).toEqual({ downloaded: [], deleted: [], version });
    expect(inits).toHaveLength(1);
    expect((inits[0]?.headers as Record<string, string>)["If-None-Match"]).toBe(
      `"${version}"`,
    );
  });

  it("does not scan cached files when the manifest version is unchanged", async () => {
    const version = "a".repeat(40);
    const manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      version,
    );
    const store = new MemoryPublicationStore();
    await store.putMeta("publicationVersion:v2", version);
    const get = vi.spyOn(store, "get");
    const list = vi.spyOn(store, "list");
    const listMetadata = vi.spyOn(store, "listMetadata");
    const fetcher = (async () =>
      new Response(JSON.stringify(manifest))) as typeof fetch;

    const result = await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
    });

    expect(result).toEqual({ downloaded: [], deleted: [], version });
    expect(get).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(listMetadata).not.toHaveBeenCalled();
  });

  it("updates unchanged file revisions without rewriting their bytes", async () => {
    const firstVersion = "a".repeat(40);
    const secondVersion = "b".repeat(40);
    let manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      firstVersion,
    );
    const store = new MemoryPublicationStore();
    const writeBatch = vi.spyOn(store, "writeBatch");
    let fileDownloads = 0;
    const fetcher = (async (input: string | URL | Request) => {
      if (String(input).endsWith("publication.json"))
        return new Response(JSON.stringify(manifest));
      fileDownloads += 1;
      return new Response("song");
    }) as typeof fetch;

    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
    });
    manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      secondVersion,
    );
    writeBatch.mockClear();
    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
    });

    expect(writeBatch).toHaveBeenCalledWith({
      writes: [],
      versionUpdates: [{ path: "a.cho", version: secondVersion }],
      removals: [],
      meta: { "publicationVersion:v2": secondVersion },
    });
    expect(fileDownloads).toBe(1);
  });

  it("shares bounded download concurrency across synchronizations", async () => {
    const entries = Array.from({ length: 12 }, (_, index) => ({
      path: `song-${index}.cho`,
      content: "song",
    }));
    const manifest = buildPublication(entries, "a".repeat(40));
    const bytes = new TextEncoder().encode("song");
    let started = 0;
    let active = 0;
    let maxActive = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = (async (input: string | URL | Request) => {
      if (String(input).endsWith("publication.json"))
        return new Response(JSON.stringify(manifest));
      started += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => {
          await gate;
          active -= 1;
          return bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          );
        },
      } as Response;
    }) as typeof fetch;

    const first = syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store: new MemoryPublicationStore(),
    });
    const second = syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store: new MemoryPublicationStore(),
    });
    await vi.waitFor(() => expect(started).toBe(4), {
      interval: 1,
      timeout: 1000,
    });
    expect(maxActive).toBe(4);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.downloaded).toHaveLength(12);
    expect(secondResult.downloaded).toHaveLength(12);
    expect(maxActive).toBeLessThanOrEqual(4);
  });

  it("leaves the store unchanged when a later file download fails", async () => {
    const manifest = buildPublication(
      [
        { path: "a.cho", content: "new a" },
        { path: "b.cho", content: "new b" },
      ],
      "a".repeat(40),
    );
    const store = new MemoryPublicationStore();
    await store.put("a.cho", new TextEncoder().encode("old a"), "old-a-hash");
    await store.put(
      "stale.cho",
      new TextEncoder().encode("stale"),
      "stale-hash",
    );
    await store.putMeta("publicationVersion:v2", "old-version");
    const requestedFiles: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("publication.json"))
        return new Response(JSON.stringify(manifest));
      requestedFiles.push(url.split("/").at(-1)!);
      return url.endsWith("a.cho")
        ? new Response("new a")
        : new Response("failure", { status: 503 });
    }) as typeof fetch;

    await expect(
      syncPublication({
        fetch: fetcher,
        baseUrl: "https://example.test/library/",
        store,
      }),
    ).rejects.toThrow("HTTP 503");

    expect(requestedFiles).toEqual(["a.cho", "b.cho"]);
    expect(await store.list()).toEqual(["a.cho", "stale.cho"]);
    expect(new TextDecoder().decode((await store.get("a.cho"))?.bytes)).toBe(
      "old a",
    );
    expect(await store.get("b.cho")).toBeUndefined();
    expect(
      new TextDecoder().decode((await store.get("stale.cho"))?.bytes),
    ).toBe("stale");
    expect(await store.getMeta("publicationVersion:v2")).toBe("old-version");
  });

  it("keeps the completion marker unset after a partial batch and recovers on retry", async () => {
    const version = "a".repeat(40);
    const manifest = buildPublication(
      [
        { path: "a.cho", content: "new a" },
        { path: "b.cho", content: "new b" },
      ],
      version,
    );
    class PartiallyFailingStore extends MemoryPublicationStore {
      private failed = false;
      override async writeBatch(
        batch: Parameters<MemoryPublicationStore["writeBatch"]>[0],
      ) {
        if (!this.failed) {
          this.failed = true;
          const first = batch.writes[0];
          if (first) await this.put(first.path, first.bytes, first.sha256);
          throw new Error("batch interrupted");
        }
        await super.writeBatch(batch);
      }
    }
    const store = new PartiallyFailingStore();
    await store.put(
      "stale.cho",
      new TextEncoder().encode("stale"),
      "stale-hash",
    );
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("publication.json"))
        return new Response(JSON.stringify(manifest));
      return new Response(url.endsWith("a.cho") ? "new a" : "new b");
    }) as typeof fetch;

    await expect(
      syncPublication({
        fetch: fetcher,
        baseUrl: "https://example.test/library/",
        store,
      }),
    ).rejects.toThrow("batch interrupted");
    expect(await store.getMeta("publicationVersion:v2")).toBeUndefined();
    expect(await store.get("b.cho")).toBeUndefined();
    expect(await store.get("stale.cho")).toBeDefined();

    const recovered = await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
    });
    expect(recovered.downloaded).toEqual(["b.cho"]);
    expect(recovered.deleted).toEqual(["stale.cho"]);
    expect(await store.getMeta("publicationVersion:v2")).toBe(version);
    expect((await store.get("a.cho"))?.version).toBe(version);
  });

  it("tracks default and LFS synchronization completion separately", async () => {
    const version = "a".repeat(40);
    const manifest = buildPublication(
      [{ path: "audio.opus", content: "audio" }],
      version,
    );
    manifest.files[0]!.lfs = true;
    const store = new MemoryPublicationStore();
    await store.putMeta("publicationVersion:v2", version);
    const fetcher = (async (input: string | URL | Request) =>
      String(input).endsWith("publication.json")
        ? new Response(JSON.stringify(manifest))
        : new Response("audio")) as typeof fetch;

    const result = await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store,
      includeLfs: true,
    });

    expect(result.downloaded).toEqual(["audio.opus"]);
    expect(await store.getMeta("publicationVersion:v2:lfs")).toBe(version);
  });

  it("resolves file URLs against the manifest's pinned base", async () => {
    const commit = "b".repeat(40);
    const manifest = buildPublication(
      [{ path: "set/song one.cho", content: "pinned song" }],
      commit,
      { base: `at/${commit}/` },
    );
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      return url.endsWith("publication.json")
        ? new Response(JSON.stringify(manifest))
        : new Response("pinned song");
    }) as typeof fetch;
    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store: new MemoryPublicationStore(),
    });
    expect(requested[1]).toBe(
      `https://example.test/library/at/${commit}/set/song%20one.cho`,
    );
  });

  it("treats publication bases without trailing slashes as directories", async () => {
    const builtManifest = buildPublication(
      [{ path: "morning.cho", content: "song" }],
      "f".repeat(40),
      { base: "songs" },
    );
    expect(builtManifest.base).toBe("songs/");
    const manifest = { ...builtManifest, base: "songs" };
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      return url.endsWith("publication.json")
        ? new Response(JSON.stringify(manifest))
        : new Response("song");
    }) as typeof fetch;

    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store: new MemoryPublicationStore(),
    });

    expect(requested[1]).toBe("https://example.test/library/songs/morning.cho");
  });

  it("resolves file URLs against a redirected manifest response URL", async () => {
    const manifest = buildPublication(
      [{ path: "song.cho", content: "redirected song" }],
      "f".repeat(40),
    );
    const requested: string[] = [];
    const manifestResponse = new Response(JSON.stringify(manifest));
    Object.defineProperty(manifestResponse, "url", {
      value: "https://cdn.example.test/releases/publication.json",
    });
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      return url.endsWith("publication.json")
        ? manifestResponse
        : new Response("redirected song");
    }) as typeof fetch;

    await syncPublication({
      fetch: fetcher,
      baseUrl: "https://origin.example.test/library/",
      store: new MemoryPublicationStore(),
    });

    expect(requested).toEqual([
      "https://origin.example.test/library/publication.json",
      "https://cdn.example.test/releases/song.cho",
    ]);
  });

  it("accepts drive-relative file names in manifests", async () => {
    const manifest = buildPublication(
      [{ path: "D: Morning.cho", content: "song" }],
      "d".repeat(40),
    );
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      return url.endsWith("publication.json")
        ? new Response(JSON.stringify(manifest))
        : new Response("song");
    }) as typeof fetch;
    const result = await syncPublication({
      fetch: fetcher,
      baseUrl: "https://example.test/library/",
      store: new MemoryPublicationStore(),
    });

    expect(result.downloaded).toEqual(["D: Morning.cho"]);
    expect(requested[1]).toBe(
      "https://example.test/library/D%3A%20Morning.cho",
    );
  });

  it("rejects drive-absolute, backslash, and .git manifest paths", async () => {
    for (const path of ["C:/foo", "bad\\name.cho", ".Git/config"]) {
      const manifest = buildPublication(
        [{ path, content: "song" }],
        "e".repeat(40),
      );
      const fetcher = (async () =>
        new Response(JSON.stringify(manifest))) as typeof fetch;
      await expect(
        syncPublication({
          fetch: fetcher,
          baseUrl: "https://example.test/library/",
          store: new MemoryPublicationStore(),
        }),
      ).rejects.toThrow("Invalid publication file entry");
    }
  });

  it("syncs files when WebCrypto subtle is unavailable", async () => {
    const manifest = buildPublication(
      [{ path: "a.cho", content: "song" }],
      "c".repeat(40),
    );
    const store = new MemoryPublicationStore();
    const fetcher = (async (input: string | URL | Request) =>
      String(input).endsWith("publication.json")
        ? new Response(JSON.stringify(manifest))
        : new Response("song")) as typeof fetch;
    vi.stubGlobal("crypto", { subtle: undefined } as unknown as Crypto);

    try {
      const result = await syncPublication({
        fetch: fetcher,
        baseUrl: "http://example.test/library/",
        store,
      });
      expect(result.downloaded).toEqual(["a.cho"]);
      expect((await store.get("a.cho"))?.sha256).toBe(
        manifest.files[0]?.sha256,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
