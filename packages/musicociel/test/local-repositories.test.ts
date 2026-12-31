import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  RepositoryAccessError,
  RepositoryConflictError,
  setOpfsDisabledForTesting,
  type FsDirectoryHandle,
  type FsFileHandle,
} from "@musicociel/repository";
import {
  BROWSER_LOCAL_LIBRARY_ID,
  LOCAL_FOLDER_PREFIX,
  LocalRepositoryManager,
  OPENED_FILES_LIBRARY_ID,
  isLocalLibraryId,
} from "../src/client/lib/local-repositories.js";
import {
  RemoteRepository,
  RepositoryRegistry,
} from "../src/client/lib/repositories.js";
import {
  OpfsPublicationStore,
  createPublicationStore,
} from "../src/client/lib/storage.js";
import {
  fetchSharedTrackBlob,
  loadSharedArrangement,
  saveArrangementToLibrary,
} from "../src/client/lib/shared-tracks.js";
import { localRepositories } from "../src/client/lib/local-repositories.js";

function createMockOpfsRoot(): FsDirectoryHandle {
  const createFile = (name: string): FsFileHandle => {
    let bytes = new Uint8Array();
    const handle: FsFileHandle = {
      kind: "file",
      name,
      async getFile() {
        return {
          name,
          size: bytes.byteLength,
          lastModified: Date.now(),
          async arrayBuffer() {
            return bytes.slice().buffer;
          },
        };
      },
      async createWritable() {
        const chunks: Uint8Array[] = [];
        return {
          async write(data) {
            if (typeof data === "string")
              chunks.push(new TextEncoder().encode(data));
            else if (data instanceof Uint8Array)
              chunks.push(new Uint8Array(data));
            else chunks.push(new Uint8Array(await data.arrayBuffer()));
          },
          async close() {
            const total = chunks.reduce((s, c) => s + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) {
              merged.set(c, off);
              off += c.byteLength;
            }
            bytes = merged;
          },
        };
      },
    };
    return handle;
  };
  const createDir = (name: string): FsDirectoryHandle => {
    const children = new Map<string, FsFileHandle | FsDirectoryHandle>();
    return {
      kind: "directory",
      name,
      async *entries() {
        for (const entry of children.entries()) yield entry;
      },
      async getFileHandle(childName, opts) {
        const existing = children.get(childName);
        if (existing) {
          if (existing.kind !== "file") throw new Error("Not a file");
          return existing;
        }
        if (!opts?.create) throw new Error(`Not found: ${childName}`);
        const created = createFile(childName);
        children.set(childName, created);
        return created;
      },
      async getDirectoryHandle(childName, opts) {
        const existing = children.get(childName);
        if (existing) {
          if (existing.kind !== "directory") throw new Error("Not a directory");
          return existing;
        }
        if (!opts?.create) throw new Error(`Not found: ${childName}`);
        const created = createDir(childName);
        children.set(childName, created);
        return created;
      },
      async removeEntry(childName) {
        if (!children.delete(childName))
          throw new Error(`Not found: ${childName}`);
      },
    };
  };
  return createDir("opfs-root");
}

function uniqueDb(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

describe("LocalRepositoryManager", () => {
  it("identifies local library IDs without colliding with server library names", () => {
    expect(isLocalLibraryId(BROWSER_LOCAL_LIBRARY_ID)).toBe(true);
    expect(isLocalLibraryId(OPENED_FILES_LIBRARY_ID)).toBe(true);
    expect(isLocalLibraryId(`${LOCAL_FOLDER_PREFIX}songs-123`)).toBe(true);
    expect(isLocalLibraryId("main")).toBe(false);
    expect(isLocalLibraryId("local")).toBe(false);
  });

  it("respects browserLibraries and localFiles feature flags", async () => {
    const manager = new LocalRepositoryManager({
      dbName: uniqueDb("local-lib"),
      handleDbName: uniqueDb("local-handles"),
    });
    await manager.init();

    expect(
      manager.listDescriptors({
        browserLibraries: false,
        localFiles: false,
      }),
    ).toEqual([]);

    const withBrowser = manager.listDescriptors({
      browserLibraries: true,
      localFiles: false,
      browserLibraryLabel: "Local",
    });
    expect(withBrowser).toHaveLength(1);
    expect(withBrowser[0]?.id).toBe(BROWSER_LOCAL_LIBRARY_ID);
    expect(withBrowser[0]?.canEdit).toBe(true);

    const file = new File(["{title: Opened}\n\nLyrics\n"], "opened.cho", {
      type: "text/plain",
    });
    const opened = await manager.openFilesFromInput([file]);
    expect(opened).toEqual([
      { library: OPENED_FILES_LIBRARY_ID, path: "opened.cho" },
    ]);

    const withAll = manager.listDescriptors({
      browserLibraries: true,
      localFiles: true,
    });
    expect(withAll.map((item) => item.id)).toEqual([
      BROWSER_LOCAL_LIBRARY_ID,
      OPENED_FILES_LIBRARY_ID,
    ]);

    manager.clearOpenedFiles();
    expect(
      manager.listDescriptors({ browserLibraries: true, localFiles: true }),
    ).toHaveLength(1);
  });

  it("mounts and unmounts snapshot folders", async () => {
    const manager = new LocalRepositoryManager({
      dbName: uniqueDb("local-lib"),
      handleDbName: uniqueDb("local-handles"),
    });
    await manager.init();

    const descriptor = await manager.openFolderSnapshot([
      {
        name: "grace.cho",
        webkitRelativePath: "MySongs/grace.cho",
        lastModified: 1,
        arrayBuffer: async () =>
          new TextEncoder().encode("{title: Grace}\n\nLyrics\n").buffer,
      },
    ]);
    expect(descriptor).toBeDefined();
    expect(descriptor?.name).toBe("MySongs");
    expect(descriptor?.canEdit).toBe(false);

    const backend = manager.get(descriptor!.id);
    expect(await backend?.readText("grace.cho")).toContain("{title: Grace}");

    await manager.unmountFolder(descriptor!.id);
    expect(manager.get(descriptor!.id)).toBeUndefined();
  });

  it("uses OPFS for the browser-local library when available", async () => {
    const root = createMockOpfsRoot();
    const manager = new LocalRepositoryManager({
      dbName: uniqueDb("local-lib"),
      handleDbName: uniqueDb("local-handles"),
      getDirectory: async () => root,
    });
    await manager.init();
    expect(manager.getBrowserLibrary().kind).toBe("opfs");
    await manager
      .getBrowserLibrary()
      .write([{ path: "song.cho", content: "{title: OPFS Song}\n" }]);
    expect(await manager.getBrowserLibrary().readText("song.cho")).toBe(
      "{title: OPFS Song}\n",
    );
  });
});

describe("OpfsPublicationStore and RemoteRepository", () => {
  it("stores files, metadata, and commit snapshots in OPFS and falls back to IndexedDB when disabled", async () => {
    const root = createMockOpfsRoot();
    const store = await createPublicationStore("songs", {
      getDirectory: async () => root,
    });
    expect(store).toBeInstanceOf(OpfsPublicationStore);

    await store.put(
      "amazing.cho",
      new TextEncoder().encode("{title: Amazing}\n"),
      "sha1",
      "v1",
    );
    await store.putMeta("head", "abc123");
    await store.putSnapshot(
      "abc123",
      "amazing.cho",
      new TextEncoder().encode("{title: Pinned}\n"),
    );

    expect(await store.list()).toEqual(["amazing.cho"]);
    expect(await store.listMetadata()).toEqual([
      { path: "amazing.cho", sha256: "sha1", version: "v1" },
    ]);
    await store.writeBatch({
      writes: [
        {
          path: "batched.cho",
          bytes: new TextEncoder().encode("{title: Batched}\n"),
          sha256: "sha2",
          version: "v2",
        },
      ],
      versionUpdates: [{ path: "amazing.cho", version: "v2" }],
      removals: [],
    });
    expect(await store.listMetadata()).toEqual([
      { path: "amazing.cho", sha256: "sha1", version: "v2" },
      { path: "batched.cho", sha256: "sha2", version: "v2" },
    ]);
    expect(
      new TextDecoder().decode((await store.get("batched.cho"))?.bytes),
    ).toBe("{title: Batched}\n");
    expect((await store.get("amazing.cho"))?.version).toBe("v2");
    await store.writeBatch({
      writes: [],
      versionUpdates: [],
      removals: ["batched.cho"],
    });
    expect(await store.list()).toEqual(["amazing.cho"]);
    expect(await store.getMeta("head")).toBe("abc123");
    expect(
      new TextDecoder().decode((await store.get("amazing.cho"))?.bytes),
    ).toBe("{title: Amazing}\n");
    expect(
      new TextDecoder().decode(
        await store.getSnapshot("abc123", "amazing.cho"),
      ),
    ).toBe("{title: Pinned}\n");

    await store.delete("amazing.cho");
    expect(await store.list()).toEqual([]);

    setOpfsDisabledForTesting(true);
    try {
      const fallback = await createPublicationStore("songs", {
        getDirectory: async () => root,
        databaseName: uniqueDb("pub-fallback"),
      });
      expect(fallback).not.toBeInstanceOf(OpfsPublicationStore);
      await fallback.close();
    } finally {
      setOpfsDisabledForTesting(false);
    }
  });

  it("reads, writes, deletes, and enforces 401/403/409 via RemoteRepository and RepositoryRegistry", async () => {
    const root = createMockOpfsRoot();
    const store = new OpfsPublicationStore("remote-lib", {
      getDirectory: async () => root,
    });
    await store.put(
      "cached.cho",
      new TextEncoder().encode("{title: Cached}\n"),
      "sha1",
    );

    const registry = new RepositoryRegistry(
      new LocalRepositoryManager({
        dbName: uniqueDb("reg-local"),
        handleDbName: uniqueDb("reg-handles"),
        getDirectory: async () => root,
      }),
    );

    const localRepo = await registry.get(BROWSER_LOCAL_LIBRARY_ID);
    expect(localRepo?.kind).toBe("opfs");

    // 403 must throw RepositoryAccessError without falling back to cached bytes
    const deniedRepo = new RemoteRepository("remote-lib", "remote-lib", {
      store,
      fetcher: (async () =>
        new Response("Forbidden", { status: 403 })) as typeof fetch,
    });
    await expect(deniedRepo.read("cached.cho")).rejects.toBeInstanceOf(
      RepositoryAccessError,
    );

    // Network failure falls back to OPFS cache
    const offlineRepo = new RemoteRepository("remote-lib", "remote-lib", {
      store,
      fetcher: (async () => {
        throw new TypeError("offline");
      }) as typeof fetch,
    });
    expect(await offlineRepo.readText("cached.cho")).toBe("{title: Cached}\n");
    expect((await offlineRepo.list()).map((e) => e.path)).toEqual([
      "cached.cho",
    ]);

    // Online reads keep the publication revision in the cache metadata
    const version = "a".repeat(40);
    const onlineRepo = new RemoteRepository("remote-lib", "remote-lib", {
      store,
      fetcher: (async () =>
        new Response("versioned song", {
          headers: { ETag: `"${version}"` },
        })) as typeof fetch,
    });
    expect(await onlineRepo.readText("versioned.cho")).toBe("versioned song");
    expect((await store.get("versioned.cho"))?.version).toBe(version);
    expect(await offlineRepo.readAt(version, "versioned.cho")).toEqual(
      new TextEncoder().encode("versioned song"),
    );

    // 409 throws RepositoryConflictError
    const conflictRepo = new RemoteRepository("remote-lib", "remote-lib", {
      access: "write",
      store,
      fetcher: (async () =>
        new Response("Conflict", { status: 409 })) as typeof fetch,
    });
    await expect(
      conflictRepo.write([{ path: "cached.cho", content: "new" }], {
        expectedHead: "old",
      }),
    ).rejects.toBeInstanceOf(RepositoryConflictError);

    // Successful delete evicts from OPFS cache
    const nextVersion = "b".repeat(40);
    const deleteRepo = new RemoteRepository("remote-lib", "remote-lib", {
      access: "write",
      store,
      fetcher: (async () =>
        new Response(JSON.stringify({ commit: nextVersion }), {
          status: 200,
        })) as typeof fetch,
    });
    const res = await deleteRepo.delete("cached.cho", {
      expectedHead: "head1",
    });
    expect(res.head).toBe(nextVersion);
    expect(await store.list()).toEqual(["versioned.cho"]);
  });

  it("batches multiple remote writes into one atomic commit request", async () => {
    const root = createMockOpfsRoot();
    const store = new OpfsPublicationStore("remote-lib", {
      getDirectory: async () => root,
    });
    const calls: Array<{
      url: string;
      method?: string;
      body?: BodyInit | null;
    }> = [];
    const head = "c".repeat(40);
    const repo = new RemoteRepository("remote-lib", "remote-lib", {
      access: "write",
      store,
      fetcher: (async (input, init) => {
        calls.push({
          url: String(input),
          method: init?.method,
          body: init?.body,
        });
        return new Response(JSON.stringify({ commit: head }), {
          status: 200,
        });
      }) as typeof fetch,
    });

    const result = await repo.write(
      [
        { path: "one.cho", content: "{title: One}\n" },
        { path: "binary.bin", content: new Uint8Array([0, 1, 254, 255]) },
        { path: "old.cho", delete: true },
      ],
      { message: "Upload files" },
    );

    expect(result.head).toBe(head);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toBe("/api/libraries/remote-lib/commit");
    const payload = JSON.parse(String(calls[0]?.body)) as {
      message?: string;
      files: Array<{
        path: string;
        content: string | null;
        encoding?: string;
      }>;
    };
    expect(payload.message).toBe("Upload files");
    expect(payload.files).toEqual([
      {
        path: "one.cho",
        content: Buffer.from("{title: One}\n").toString("base64"),
        encoding: "base64",
      },
      {
        path: "binary.bin",
        content: Buffer.from([0, 1, 254, 255]).toString("base64"),
        encoding: "base64",
      },
      { path: "old.cho", content: null },
    ]);
    expect(await store.get("one.cho")).toBeDefined();
    expect(await store.get("binary.bin")).toBeDefined();
  });

  it("invokes a passed fetcher without a repository receiver", async () => {
    const root = createMockOpfsRoot();
    const store = new OpfsPublicationStore("remote-lib", {
      getDirectory: async () => root,
    });
    const strictFetcher = function (this: unknown) {
      if (this !== undefined) throw new TypeError("Illegal invocation");
      return Promise.resolve(new Response("song text"));
    } as typeof fetch;
    const repo = new RemoteRepository("remote-lib", "remote-lib", {
      store,
      fetcher: strictFetcher,
    });
    await expect(repo.readText("song.cho")).resolves.toBe("song text");
    await store.close();
  });

  it("saves, loads, and reads audio tracks for arrangements in a local library without hitting the server", async () => {
    await localRepositories.init();
    const browserLib = localRepositories.getBrowserLibrary();
    await browserLib.clear();
    await browserLib.write([
      { path: "grace.cho", content: "{title: Amazing Grace}\n[G]Amazing\n" },
    ]);

    const neverFetch = (() => {
      throw new Error("should not call fetch for local library");
    }) as unknown as typeof fetch;

    const audioBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const saved = await saveArrangementToLibrary({
      library: BROWSER_LOCAL_LIBRARY_ID,
      songPath: "grace.cho",
      tracks: [
        {
          config: {
            id: "vocal",
            name: "Vocals",
            gain: 1,
            pan: 0,
            mute: false,
            solo: true,
            offset: 0,
          },
          blob: new Blob([audioBytes], { type: "audio/ogg" }),
          fileName: "vocal.opus",
        },
      ],
      generatedTracks: [
        {
          id: "abc-score-voice-1",
          name: "Soprano",
          gain: 0.7,
          pan: 0.25,
          mute: true,
          solo: true,
          offset: 0,
          generated: "abc-score",
        },
        {
          id: "abc-score-voice-2",
          name: "Alto",
          gain: 0.9,
          pan: -0.25,
          mute: false,
          solo: false,
          offset: 0,
          generated: "abc-score",
        },
      ],
      markers: [{ time: 1.5, position: { section: 0 } }],
      fetcher: neverFetch,
    });

    expect(saved.arrangement.arrangementPath).toBe("grace.musicociel");
    expect(saved.arrangement.tracks).toHaveLength(1);
    expect(saved.arrangement.generatedTracks).toHaveLength(2);
    expect(saved.arrangement.rawText).toContain("type: abc-score");
    expect(saved.arrangement.rawText).toContain("mute: true");
    expect(saved.arrangement.rawText).toContain("solo: true");

    const loaded = await loadSharedArrangement(
      BROWSER_LOCAL_LIBRARY_ID,
      "grace.cho",
      neverFetch,
    );
    expect(loaded?.arrangementPath).toBe("grace.musicociel");
    expect(loaded?.tracks).toHaveLength(1);
    expect(loaded?.tracks[0]?.config.solo).toBe(true);
    expect(loaded?.generatedTracks).toEqual([
      {
        id: "abc-score-voice-1",
        name: "Soprano",
        gain: 0.7,
        pan: 0.25,
        mute: true,
        solo: true,
        offset: 0,
        generated: "abc-score",
      },
      {
        id: "abc-score-voice-2",
        name: "Alto",
        gain: 0.9,
        pan: -0.25,
        mute: false,
        solo: false,
        offset: 0,
        generated: "abc-score",
      },
    ]);
    expect(loaded?.markers).toEqual([{ time: 1.5, position: { section: 0 } }]);

    const blob = await fetchSharedTrackBlob(
      BROWSER_LOCAL_LIBRARY_ID,
      loaded!.tracks[0]!.repoPath,
      undefined,
      undefined,
      neverFetch,
    );
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(audioBytes);
    await browserLib.clear();
  });
});
