import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  INDEXEDDB_BLOB_THRESHOLD_BYTES,
  RepositoryAccessError,
  RepositoryConflictError,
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
import { createPublicationStore } from "../src/client/lib/storage.js";
import {
  fetchSharedTrackBlob,
  loadSharedArrangement,
  saveArrangementToLibrary,
} from "../src/client/lib/shared-tracks.js";
import { localRepositories } from "../src/client/lib/local-repositories.js";

const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function uniqueDb(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

async function readIndexedDbRecord(
  databaseName: string,
  storeName: string,
  key: string,
): Promise<unknown> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 3);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(storeName, "readonly");
      const request = transaction.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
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
    expect(descriptor?.id.slice(LOCAL_FOLDER_PREFIX.length)).toMatch(uuidV4);
    expect(descriptor?.name).toBe("MySongs");
    expect(descriptor?.canEdit).toBe(false);

    const backend = manager.get(descriptor!.id);
    expect(await backend?.readText("grace.cho")).toContain("{title: Grace}");

    await manager.unmountFolder(descriptor!.id);
    expect(manager.get(descriptor!.id)).toBeUndefined();
  });

  it("uses persisted visual display names without renaming repository backends", async () => {
    const storage = memoryStorage();
    const manager = new LocalRepositoryManager({
      dbName: uniqueDb("local-lib"),
      handleDbName: uniqueDb("local-handles"),
      storage,
    });
    await manager.init();

    manager.setDisplayName(BROWSER_LOCAL_LIBRARY_ID, "  Band songs  ");
    expect(
      manager.listDescriptors({ browserLibraries: true, localFiles: false })[0]
        ?.name,
    ).toBe("Band songs");
    expect(manager.getBrowserLibrary().name).toBe("Local");

    const reloaded = new LocalRepositoryManager({
      dbName: uniqueDb("local-lib"),
      handleDbName: uniqueDb("local-handles"),
      storage,
    });
    expect(
      reloaded.listDescriptors({ browserLibraries: true, localFiles: false })[0]
        ?.name,
    ).toBe("Band songs");

    reloaded.setDisplayName(BROWSER_LOCAL_LIBRARY_ID, "");
    expect(
      reloaded.listDescriptors({
        browserLibraries: true,
        localFiles: false,
        browserLibraryLabel: "Local",
      })[0]?.name,
    ).toBe("Local");
  });

  it("uses IndexedDB for the browser-local library", async () => {
    const manager = new LocalRepositoryManager({
      dbName: uniqueDb("local-lib"),
      handleDbName: uniqueDb("local-handles"),
    });
    await manager.init();
    expect(manager.getBrowserLibrary().kind).toBe("indexeddb");
    await manager
      .getBrowserLibrary()
      .write([{ path: "song.cho", content: "{title: Browser Song}\n" }]);
    expect(await manager.getBrowserLibrary().readText("song.cho")).toBe(
      "{title: Browser Song}\n",
    );
  });
});

describe("IndexedDbPublicationStore and RemoteRepository", () => {
  it("stores files, metadata, and commit snapshots in IndexedDB", async () => {
    const databaseName = uniqueDb("publications");
    const store = await createPublicationStore("songs", {
      databaseName,
    });

    await store.put(
      "amazing.cho",
      new TextEncoder().encode("{title: Amazing}\n"),
      "sha1",
      "v1",
    );
    const stored = (await readIndexedDbRecord(
      databaseName,
      "files",
      "songs\0amazing.cho",
    )) as { content?: unknown };
    expect(stored.content).toBeInstanceOf(ArrayBuffer);
    const largeBytes = new Uint8Array(INDEXEDDB_BLOB_THRESHOLD_BYTES);
    largeBytes.set([1, 2, 3, 250, 251]);
    await store.put("large.bin", largeBytes, "sha-large");
    const storedLarge = (await readIndexedDbRecord(
      databaseName,
      "files",
      "songs\0large.bin",
    )) as { content?: unknown };
    expect(storedLarge.content).toBeInstanceOf(Blob);
    expect((storedLarge.content as Blob).size).toBe(largeBytes.byteLength);
    await store.delete("large.bin");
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
  });

  it("reads, writes, deletes, and enforces 401/403/409 via RemoteRepository and RepositoryRegistry", async () => {
    const store = await createPublicationStore("remote-lib", {
      databaseName: uniqueDb("remote-publications"),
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
      }),
    );

    const localRepo = await registry.get(BROWSER_LOCAL_LIBRARY_ID);
    expect(localRepo?.kind).toBe("indexeddb");

    // 403 must throw RepositoryAccessError without falling back to cached bytes
    const deniedRepo = new RemoteRepository("remote-lib", "remote-lib", {
      store,
      fetcher: (async () =>
        new Response("Forbidden", { status: 403 })) as typeof fetch,
    });
    await expect(deniedRepo.read("cached.cho")).rejects.toBeInstanceOf(
      RepositoryAccessError,
    );

    // Network failure falls back to the publication cache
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

    // Successful delete evicts from the publication cache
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
    const store = await createPublicationStore("remote-lib", {
      databaseName: uniqueDb("remote-publications"),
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
    const store = await createPublicationStore("remote-lib", {
      databaseName: uniqueDb("remote-publications"),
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
