import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import {
  createBrowserRepository,
  DirectoryHandleStore,
  disambiguateFileName,
  FileSystemFolderRepository,
  IndexedDbRepository,
  LocalFilesRepository,
  normalizeRepositoryPath,
  OpfsRepository,
  setOpfsDisabledForTesting,
  SnapshotFolderRepository,
  supportsOpfs,
  type FsDirectoryHandle,
  type FsFileHandle,
} from "../src/index.js";

function createMockFileHandle(
  name: string,
  initial: string | Uint8Array,
): FsFileHandle & { getBytes(): Uint8Array } {
  let bytes =
    typeof initial === "string"
      ? new TextEncoder().encode(initial)
      : new Uint8Array(initial);
  let lastModified = Date.now();
  const handle: FsFileHandle & { getBytes(): Uint8Array } = {
    kind: "file",
    name,
    async queryPermission() {
      return "granted";
    },
    async requestPermission() {
      return "granted";
    },
    async isSameEntry(other) {
      return other === handle;
    },
    async getFile() {
      return {
        name,
        size: bytes.byteLength,
        lastModified,
        async arrayBuffer() {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          return copy.buffer;
        },
      };
    },
    async createWritable() {
      const chunks: Uint8Array[] = [];
      return {
        async write(data) {
          if (typeof data === "string") {
            chunks.push(new TextEncoder().encode(data));
          } else if (data instanceof Uint8Array) {
            chunks.push(new Uint8Array(data));
          } else {
            chunks.push(new Uint8Array(await data.arrayBuffer()));
          }
        },
        async close() {
          const total = chunks.reduce((sum, item) => sum + item.byteLength, 0);
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
          }
          bytes = merged;
          lastModified = Date.now();
        },
      };
    },
    getBytes() {
      return bytes;
    },
  };
  return handle;
}

function createMockDirHandle(name: string): FsDirectoryHandle & {
  children: Map<string, FsFileHandle | FsDirectoryHandle>;
} {
  const children = new Map<string, FsFileHandle | FsDirectoryHandle>();
  const dir: FsDirectoryHandle & {
    children: Map<string, FsFileHandle | FsDirectoryHandle>;
  } = {
    kind: "directory",
    name,
    children,
    async queryPermission() {
      return "granted";
    },
    async requestPermission() {
      return "granted";
    },
    async *entries() {
      for (const entry of children.entries()) yield entry;
    },
    async getFileHandle(childName, options) {
      const existing = children.get(childName);
      if (existing) {
        if (existing.kind !== "file") throw new Error("Not a file");
        return existing;
      }
      if (!options?.create) throw new Error(`File not found: ${childName}`);
      const created = createMockFileHandle(childName, new Uint8Array());
      children.set(childName, created);
      return created;
    },
    async getDirectoryHandle(childName, options) {
      const existing = children.get(childName);
      if (existing) {
        if (existing.kind !== "directory") throw new Error("Not a directory");
        return existing;
      }
      if (!options?.create)
        throw new Error(`Directory not found: ${childName}`);
      const created = createMockDirHandle(childName);
      children.set(childName, created);
      return created;
    },
    async removeEntry(childName) {
      if (!children.delete(childName))
        throw new Error(`Entry not found: ${childName}`);
    },
    async resolve(descendant) {
      const walk = async (
        current: FsDirectoryHandle,
        prefix: string[],
      ): Promise<string[] | null> => {
        for await (const [childName, child] of current.entries()) {
          if (child === descendant) return [...prefix, childName];
          if (child.kind === "directory") {
            const found = await walk(child, [...prefix, childName]);
            if (found) return found;
          }
        }
        return null;
      };
      return walk(dir, []);
    },
  };
  return dir;
}

describe("@musicociel/repository path helpers", () => {
  it("normalizes valid paths and rejects traversal or .git", () => {
    expect(normalizeRepositoryPath("/songs//grace.cho")).toBe(
      "songs/grace.cho",
    );
    expect(() => normalizeRepositoryPath("")).toThrow();
    expect(() => normalizeRepositoryPath("../secret.cho")).toThrow();
    expect(() => normalizeRepositoryPath(".git/config")).toThrow();
    expect(() => normalizeRepositoryPath("a\\b.cho")).toThrow();
  });

  it("disambiguates duplicate file names cleanly", () => {
    const existing = new Set(["grace.cho", "grace (2).cho"]);
    expect(disambiguateFileName("grace.cho", existing)).toBe("grace (3).cho");
    expect(disambiguateFileName("other.cho", existing)).toBe("other.cho");
  });
});

describe("IndexedDbRepository", () => {
  it("stores, reads, lists, deletes, and isolates files by repo id", async () => {
    const dbName = `test-idb-repo-${Date.now()}-${Math.random()}`;
    const repoA = new IndexedDbRepository("local", "Local", dbName);
    const repoB = new IndexedDbRepository("other", "Other", dbName);

    await repoA.write([
      { path: "songs/amazing-grace.cho", content: "{title: Amazing Grace}\n" },
      { path: "setlists/sunday.musicociel", content: "format: musicociel/1\n" },
    ]);
    await repoB.write([
      { path: "songs/other.cho", content: "{title: Other}\n" },
    ]);

    expect((await repoA.list()).map((e) => e.path)).toEqual([
      "setlists/sunday.musicociel",
      "songs/amazing-grace.cho",
    ]);
    expect(await repoA.readText("songs/amazing-grace.cho")).toBe(
      "{title: Amazing Grace}\n",
    );
    expect(await repoA.exists("songs/amazing-grace.cho")).toBe(true);
    expect(await repoA.exists("songs/other.cho")).toBe(false);

    await repoA.delete("songs/amazing-grace.cho");
    expect(await repoA.exists("songs/amazing-grace.cho")).toBe(false);
    expect((await repoB.list()).map((e) => e.path)).toEqual([
      "songs/other.cho",
    ]);

    await repoA.clear();
    expect(await repoA.list()).toEqual([]);

    await repoA.close();
    await repoB.close();
  });

  it("opens legacy databases and backfills file metadata", async () => {
    const dbName = `test-idb-legacy-${Date.now()}-${Math.random()}`;
    const bytes = new TextEncoder().encode("{title: Legacy}\n");
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const legacyDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("files", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = legacyDb.transaction("files", "readwrite");
      tx.objectStore("files").put({
        key: "local\0legacy.cho",
        repoId: "local",
        path: "legacy.cho",
        bytes: copy.buffer,
        updatedAt: 123,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    legacyDb.close();

    const repo = new IndexedDbRepository("local", "Local", dbName);
    expect(await repo.list()).toEqual([
      { path: "legacy.cho", size: bytes.byteLength, lastModified: 123 },
    ]);
    expect(await repo.readText("legacy.cho")).toBe("{title: Legacy}\n");
    await repo.close();
  });
});

describe("FileSystemFolderRepository", () => {
  it("lists recursively skipping hidden/.git, reads, writes, deletes, and resolves handles", async () => {
    const root = createMockDirHandle("my-songs");
    const songsDir = createMockDirHandle("songs");
    const graceHandle = createMockFileHandle("grace.cho", "{title: Grace}\n");
    songsDir.children.set("grace.cho", graceHandle);
    songsDir.children.set(".hidden", createMockFileHandle(".hidden", "x"));
    root.children.set("songs", songsDir);
    const gitDir = createMockDirHandle(".git");
    gitDir.children.set("HEAD", createMockFileHandle("HEAD", "ref: main\n"));
    root.children.set(".git", gitDir);

    const repo = new FileSystemFolderRepository("folder:1", "my-songs", root);
    expect((await repo.list()).map((e) => e.path)).toEqual(["songs/grace.cho"]);
    expect(await repo.readText("songs/grace.cho")).toBe("{title: Grace}\n");
    expect(await repo.resolveHandlePath(graceHandle)).toBe("songs/grace.cho");

    await repo.write([
      { path: "songs/new.cho", content: "{title: New}\n" },
      { path: "songs/grace.cho", content: "{title: Updated}\n" },
    ]);
    expect(await repo.readText("songs/new.cho")).toBe("{title: New}\n");
    expect(await repo.readText("songs/grace.cho")).toBe("{title: Updated}\n");

    await repo.delete("songs/new.cho");
    expect(await repo.exists("songs/new.cho")).toBe(false);
  });
});

describe("SnapshotFolderRepository", () => {
  it("imports a FileList-like iterable stripping root folder and ignoring .git", async () => {
    const makeFile = (relPath: string, content: string) => ({
      name: relPath.split("/").at(-1)!,
      webkitRelativePath: relPath,
      lastModified: 1000,
      async arrayBuffer() {
        const bytes = new TextEncoder().encode(content);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return copy.buffer;
      },
    });

    const repo = await SnapshotFolderRepository.fromFileList("snap:1", [
      makeFile("Choir/songs/a.cho", "{title: A}"),
      makeFile("Choir/.git/config", "ignored"),
      makeFile("Choir/.DS_Store", "ignored"),
    ]);

    expect(repo.name).toBe("Choir");
    expect((await repo.list()).map((e) => e.path)).toEqual(["songs/a.cho"]);
    expect(await repo.readText("songs/a.cho")).toBe("{title: A}");
    await expect(repo.write()).rejects.toThrow(/read-only/u);
  });
});

describe("LocalFilesRepository", () => {
  it("saves in place with a FileHandle and falls back to download without one", async () => {
    const onDownload = vi.fn();
    const repo = new LocalFilesRepository("local-files", "Opened files", {
      onDownloadFallback: onDownload,
    });

    const handle = createMockFileHandle("grace.cho", "{title: Grace}");
    const path1 = await repo.addHandle(handle);
    expect(path1).toBe("grace.cho");
    expect(repo.hasFileHandle(path1)).toBe(true);
    // Deduplicates same handle
    expect(await repo.addHandle(handle)).toBe("grace.cho");

    await repo.write([{ path: path1, content: "{title: Grace Edited}" }]);
    expect(new TextDecoder().decode(handle.getBytes())).toBe(
      "{title: Grace Edited}",
    );
    expect(onDownload).not.toHaveBeenCalled();

    const path2 = repo.addBlob(
      "grace.cho",
      new TextEncoder().encode("{title: Fallback}"),
    );
    expect(path2).toBe("grace (2).cho");
    expect(repo.hasFileHandle(path2)).toBe(false);

    await repo.write([{ path: path2, content: "{title: Fallback Edited}" }]);
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onDownload.mock.calls[0]![0]).toBe("grace (2).cho");
  });
});

describe("DirectoryHandleStore", () => {
  it("persists and removes folder handle records", async () => {
    const dbName = `test-handles-${Date.now()}-${Math.random()}`;
    const store = new DirectoryHandleStore(dbName);
    // Plain serializable object stands in for structured-cloneable FileSystemDirectoryHandle in fake-indexeddb
    const fakeHandle = {
      kind: "directory",
      name: "Songs",
    } as unknown as FsDirectoryHandle;
    await store.put("folder:1", "Songs", fakeHandle);
    const listed = await store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe("folder:1");
    expect(listed[0]!.name).toBe("Songs");
    await store.remove("folder:1");
    expect(await store.list()).toEqual([]);
    await store.close();
  });
});

describe("OpfsRepository and createBrowserRepository", () => {
  it("lists, reads, writes, deletes, and clears files in OPFS", async () => {
    const root = createMockDirHandle("opfs-root");
    const repo = new OpfsRepository("local:browser", "Local", {
      getDirectory: async () => root,
    });
    expect(repo.kind).toBe("opfs");
    expect(await repo.list()).toEqual([]);

    await repo.write([
      { path: "songs/grace.cho", content: "{title: Grace}\n" },
      { path: "setlists/sunday.musicociel", content: "type: setlist\n" },
    ]);
    expect((await repo.list()).map((e) => e.path)).toEqual([
      "setlists/sunday.musicociel",
      "songs/grace.cho",
    ]);
    expect(await repo.readText("songs/grace.cho")).toBe("{title: Grace}\n");
    expect(await repo.exists("songs/grace.cho")).toBe(true);

    await repo.delete("songs/grace.cho");
    expect(await repo.exists("songs/grace.cho")).toBe(false);

    await repo.clear();
    expect(await repo.list()).toEqual([]);
  });

  it("selects OPFS when supported and falls back to IndexedDB when unavailable or disabled", async () => {
    const root = createMockDirHandle("opfs-root");
    expect(await supportsOpfs({ getDirectory: async () => root })).toBe(true);

    const opfsRepo = await createBrowserRepository("local:browser", "Local", {
      getDirectory: async () => root,
    });
    expect(opfsRepo.kind).toBe("opfs");

    setOpfsDisabledForTesting(true);
    try {
      expect(await supportsOpfs({ getDirectory: async () => root })).toBe(
        false,
      );
      const fallback = await createBrowserRepository("local:browser", "Local", {
        getDirectory: async () => root,
        indexedDbName: `test-opfs-fallback-${Date.now()}`,
      });
      expect(fallback.kind).toBe("indexeddb");
    } finally {
      setOpfsDisabledForTesting(false);
    }

    // Browser where OPFS exists but createWritable is missing (older Safari)
    const noWritableRoot = createMockDirHandle("no-writable");
    const origGetFile = noWritableRoot.getFileHandle.bind(noWritableRoot);
    noWritableRoot.getFileHandle = async (name, opts) => {
      const h = await origGetFile(name, opts);
      return {
        ...h,
        createWritable: undefined as unknown as FsFileHandle["createWritable"],
      };
    };
    const origGetDir = noWritableRoot.getDirectoryHandle.bind(noWritableRoot);
    noWritableRoot.getDirectoryHandle = async (name, opts) => {
      const d = await origGetDir(name, opts);
      const innerGetFile = d.getFileHandle.bind(d);
      d.getFileHandle = async (fn, fo) => {
        const h = await innerGetFile(fn, fo);
        return {
          ...h,
          createWritable:
            undefined as unknown as FsFileHandle["createWritable"],
        };
      };
      return d;
    };
    expect(
      await supportsOpfs({ getDirectory: async () => noWritableRoot }),
    ).toBe(false);
  });
});
