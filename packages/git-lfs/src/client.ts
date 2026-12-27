import { isLfsOid } from "./index.js";

export {
  ensureGitattributesLfs,
  formatLfsPointer,
  isLfsOid,
  LFS_MAX_POINTER_BYTES,
  LFS_MEDIA_TYPE,
  LFS_POINTER_VERSION,
  parseLfsPointer,
  type LfsPointer,
} from "./index.js";

interface StoredLfsBlob {
  oid: string;
  bytes: ArrayBuffer;
  mimeType: string;
  cachedAt: number;
}

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export class LfsBlobCache {
  private databasePromise: Promise<IDBDatabase>;

  constructor(databaseName = "musicociel-lfs-cache") {
    this.databasePromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("objects")) {
          database.createObjectStore("objects", { keyPath: "oid" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open LFS blob cache"));
    });
  }

  async get(oid: string): Promise<Blob | undefined> {
    if (!isLfsOid(oid)) return undefined;
    const database = await this.databasePromise;
    const tx = database.transaction("objects", "readonly");
    const record = (await requestPromise(
      tx.objectStore("objects").get(oid),
    )) as StoredLfsBlob | undefined;
    if (!record) return undefined;
    return new Blob([record.bytes], {
      type: record.mimeType || "application/octet-stream",
    });
  }

  async has(oid: string): Promise<boolean> {
    if (!isLfsOid(oid)) return false;
    const database = await this.databasePromise;
    const tx = database.transaction("objects", "readonly");
    const key = await requestPromise(tx.objectStore("objects").getKey(oid));
    return key !== undefined;
  }

  async put(oid: string, blob: Blob): Promise<void> {
    if (!isLfsOid(oid)) {
      throw new Error("Invalid LFS object id");
    }
    const bytes = await blob.arrayBuffer();
    const database = await this.databasePromise;
    const tx = database.transaction("objects", "readwrite");
    const record: StoredLfsBlob = {
      oid,
      bytes,
      mimeType: blob.type || "application/octet-stream",
      cachedAt: Date.now(),
    };
    await requestPromise(tx.objectStore("objects").put(record));
  }

  async delete(oid: string): Promise<void> {
    if (!isLfsOid(oid)) return;
    const database = await this.databasePromise;
    const tx = database.transaction("objects", "readwrite");
    await requestPromise(tx.objectStore("objects").delete(oid));
  }

  async close(): Promise<void> {
    (await this.databasePromise).close();
  }
}
