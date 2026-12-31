import type { GlobalSearchSetlist, GlobalSearchSong } from "./global-search.js";
import type {
  SearchIndexFileState,
  SearchIndexLibraryData,
} from "./global-search-indexer.js";

interface StoredValue<T> {
  key: string;
  value: T;
}

interface SearchIndexMetaRecord {
  library: string;
  complete: boolean;
  syncedHead?: string;
  updatedAt: string;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve(), { once: true });
    transaction.addEventListener(
      "abort",
      () =>
        reject(transaction.error ?? new Error("IndexedDB transaction aborted")),
      { once: true },
    );
  });
}

function entryKey(library: string, path: string): string {
  return `${library}\0${path}`;
}

function libraryRange(library: string): IDBKeyRange {
  const prefix = `${library}\0`;
  return IDBKeyRange.bound(prefix, `${prefix}\uffff`);
}

function storedValue<T>(
  library: string,
  path: string,
  value: T,
): StoredValue<T> {
  return { key: entryKey(library, path), value };
}

export class GlobalSearchIndexStore {
  private databasePromise: Promise<IDBDatabase> | undefined;

  constructor(private readonly databaseName = "musicociel-global-search") {}

  private database(): Promise<IDBDatabase> {
    this.databasePromise ??= new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      const request = indexedDB.open(this.databaseName, 3);
      request.onupgradeneeded = () => {
        const database = request.result;
        for (const storeName of ["files", "songs", "setlists"]) {
          if (database.objectStoreNames.contains(storeName)) {
            database.deleteObjectStore(storeName);
          }
          database.createObjectStore(storeName, { keyPath: "key" });
        }
        if (database.objectStoreNames.contains("meta")) {
          database.deleteObjectStore("meta");
        }
        database.createObjectStore("meta", { keyPath: "library" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open search index"));
    });
    return this.databasePromise;
  }

  async load(library: string): Promise<SearchIndexLibraryData | undefined> {
    const database = await this.database();
    const transaction = database.transaction(
      ["files", "songs", "setlists", "meta"],
      "readonly",
    );
    const range = libraryRange(library);
    const results = await Promise.all([
      requestResult(transaction.objectStore("files").getAll(range)),
      requestResult(transaction.objectStore("songs").getAll(range)),
      requestResult(transaction.objectStore("setlists").getAll(range)),
      requestResult(transaction.objectStore("meta").get(library)),
      transactionComplete(transaction),
    ]);
    const meta = results[3] as SearchIndexMetaRecord | undefined;
    if (!meta) return undefined;
    const files = (results[0] as Array<StoredValue<SearchIndexFileState>>).map(
      (file) => file.value,
    );
    const songs = (results[1] as Array<StoredValue<GlobalSearchSong>>).map(
      (song) => song.value,
    );
    const setlists = (
      results[2] as Array<StoredValue<GlobalSearchSetlist>>
    ).map((setlist) => setlist.value);
    return {
      files,
      songs,
      setlists,
      complete: meta.complete,
      ...(meta.syncedHead ? { syncedHead: meta.syncedHead } : {}),
    };
  }

  async save(
    library: string,
    previous: SearchIndexLibraryData | undefined,
    next: SearchIndexLibraryData,
  ): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction(
      ["files", "songs", "setlists", "meta"],
      "readwrite",
    );
    const fileStore = transaction.objectStore("files");
    const songStore = transaction.objectStore("songs");
    const setlistStore = transaction.objectStore("setlists");

    const previousFiles = new Map(
      previous?.files.map((file) => [file.path, file] as const) ?? [],
    );
    const nextFiles = new Map(
      next.files.map((file) => [file.path, file] as const),
    );
    for (const [path, file] of nextFiles) {
      if (previousFiles.get(path) !== file) {
        fileStore.put(storedValue(library, path, file));
      }
    }
    for (const path of previousFiles.keys()) {
      if (!nextFiles.has(path)) fileStore.delete(entryKey(library, path));
    }

    const previousSongs = new Map(
      previous?.songs.map((song) => [song.path, song] as const) ?? [],
    );
    const nextSongs = new Map(
      next.songs.map((song) => [song.path, song] as const),
    );
    for (const [path, song] of nextSongs) {
      if (previousSongs.get(path) !== song) {
        songStore.put(storedValue(library, path, song));
      }
    }
    for (const path of previousSongs.keys()) {
      if (!nextSongs.has(path)) songStore.delete(entryKey(library, path));
    }

    const previousSetlists = new Map(
      previous?.setlists.map((setlist) => [setlist.path, setlist] as const) ??
        [],
    );
    const nextSetlists = new Map(
      next.setlists.map((setlist) => [setlist.path, setlist] as const),
    );
    for (const [path, setlist] of nextSetlists) {
      if (previousSetlists.get(path) !== setlist) {
        setlistStore.put(storedValue(library, path, setlist));
      }
    }
    for (const path of previousSetlists.keys()) {
      if (!nextSetlists.has(path)) setlistStore.delete(entryKey(library, path));
    }

    transaction.objectStore("meta").put({
      library,
      complete: next.complete,
      ...(next.syncedHead ? { syncedHead: next.syncedHead } : {}),
      updatedAt: new Date().toISOString(),
    } satisfies SearchIndexMetaRecord);
    await transactionComplete(transaction);
  }

  async close(): Promise<void> {
    if (!this.databasePromise) return;
    (await this.databasePromise).close();
    this.databasePromise = undefined;
  }
}
