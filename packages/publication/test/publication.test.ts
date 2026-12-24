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
    await store.putMeta("publicationVersion", "old-version");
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
    expect(await store.getMeta("publicationVersion")).toBe("old-version");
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
