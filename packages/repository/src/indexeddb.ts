import { normalizeRepositoryPath } from "./path.js";
import {
  toBytes,
  toText,
  type RepositoryBackend,
  type RepositoryCapabilities,
  type RepositoryEntry,
  type RepositoryFileChange,
} from "./types.js";

interface StoredRepoFile {
  key: string;
  repoId: string;
  path: string;
  bytes: ArrayBuffer;
  updatedAt: number;
}

interface StoredRepoFileMetadata {
  key: string;
  repoId: string;
  path: string;
  size: number;
  updatedAt: number;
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

async function runTx<T>(
  transaction: IDBTransaction,
  request: IDBRequest<T>,
): Promise<T> {
  const [result] = await Promise.all([
    requestResult(request),
    transactionComplete(transaction),
  ]);
  return result;
}

function copyBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export class IndexedDbRepository implements RepositoryBackend {
  readonly kind = "indexeddb" as const;
  readonly access = "write" as const;
  readonly capabilities: RepositoryCapabilities = {
    write: true,
    delete: true,
    history: false,
    sync: false,
    watch: false,
  };

  private databasePromise: Promise<IDBDatabase>;

  constructor(
    readonly id: string,
    readonly name = id,
    databaseName = "musicociel-local-libraries",
  ) {
    this.databasePromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      const request = indexedDB.open(databaseName, 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("files")) {
          db.createObjectStore("files", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("fileMetadata")) {
          db.createObjectStore("fileMetadata", { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(
          request.error ?? new Error("Could not open local repository DB"),
        );
    });
  }

  private fileKey(path: string): string {
    return `${this.id}\0${path}`;
  }

  async list(): Promise<RepositoryEntry[]> {
    const db = await this.databasePromise;
    const prefix = `${this.id}\0`;
    const metadataTx = db.transaction(["files", "fileMetadata"], "readonly");
    const fileKeysRequest = metadataTx.objectStore("files").getAllKeys();
    const metadataRequest = metadataTx.objectStore("fileMetadata").getAll();
    const [fileKeys, stored] = await Promise.all([
      requestResult(fileKeysRequest),
      requestResult(metadataRequest),
      transactionComplete(metadataTx),
    ]);
    const metadata = new Map(
      (stored as StoredRepoFileMetadata[])
        .filter((record) => record.repoId === this.id)
        .map((record) => [record.key, record] as const),
    );
    const legacyKeys = fileKeys.filter(
      (key): key is string =>
        typeof key === "string" && key.startsWith(prefix) && !metadata.has(key),
    );
    if (legacyKeys.length) {
      const backfillTx = db.transaction(["files", "fileMetadata"], "readwrite");
      const fileStore = backfillTx.objectStore("files");
      const metadataStore = backfillTx.objectStore("fileMetadata");
      for (const key of legacyKeys) {
        const request = fileStore.get(key);
        request.onsuccess = () => {
          const file = request.result as StoredRepoFile | undefined;
          if (!file) return;
          const record = {
            key,
            repoId: file.repoId,
            path: file.path,
            size: file.bytes.byteLength,
            updatedAt: file.updatedAt,
          } satisfies StoredRepoFileMetadata;
          metadata.set(key, record);
          metadataStore.put(record);
        };
      }
      await transactionComplete(backfillTx);
    }
    return [...metadata.values()]
      .map((record) => ({
        path: record.path,
        size: record.size,
        lastModified: record.updatedAt,
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async read(rawPath: string): Promise<Uint8Array> {
    const path = normalizeRepositoryPath(rawPath);
    const db = await this.databasePromise;
    const tx = db.transaction("files", "readonly");
    const record = (await runTx(
      tx,
      tx.objectStore("files").get(this.fileKey(path)),
    )) as StoredRepoFile | undefined;
    if (!record) throw new Error(`File not found: ${path}`);
    return new Uint8Array(record.bytes);
  }

  async readText(path: string): Promise<string> {
    return toText(await this.read(path));
  }

  async exists(rawPath: string): Promise<boolean> {
    const path = normalizeRepositoryPath(rawPath);
    const db = await this.databasePromise;
    const tx = db.transaction("files", "readonly");
    const record = await runTx(
      tx,
      tx.objectStore("files").getKey(this.fileKey(path)),
    );
    return record !== undefined;
  }

  async write(changes: readonly RepositoryFileChange[]): Promise<void> {
    if (!changes.length) return;
    const normalized = changes.map((change) =>
      "delete" in change
        ? { path: normalizeRepositoryPath(change.path), delete: true as const }
        : {
            path: normalizeRepositoryPath(change.path),
            bytes: copyBuffer(toBytes(change.content)),
          },
    );
    const db = await this.databasePromise;
    const tx = db.transaction(["files", "fileMetadata"], "readwrite");
    const store = tx.objectStore("files");
    const metadataStore = tx.objectStore("fileMetadata");
    const now = Date.now();
    for (const change of normalized) {
      const key = this.fileKey(change.path);
      if ("delete" in change) {
        store.delete(key);
        metadataStore.delete(key);
      } else {
        store.put({
          key,
          repoId: this.id,
          path: change.path,
          bytes: change.bytes,
          updatedAt: now,
        } satisfies StoredRepoFile);
        metadataStore.put({
          key,
          repoId: this.id,
          path: change.path,
          size: change.bytes.byteLength,
          updatedAt: now,
        } satisfies StoredRepoFileMetadata);
      }
    }
    await transactionComplete(tx);
  }

  async delete(rawPath: string): Promise<void> {
    await this.write([{ path: rawPath, delete: true }]);
  }

  async clear(): Promise<void> {
    const entries = await this.list();
    if (!entries.length) return;
    await this.write(
      entries.map((entry) => ({ path: entry.path, delete: true as const })),
    );
  }

  async close(): Promise<void> {
    (await this.databasePromise).close();
  }
}
