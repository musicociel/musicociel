import type {
  PublicationBatch,
  PublicationStore,
} from "@musicociel/publication/client";
import {
  readStoredBinaryValue,
  storeBinaryValue,
  type StoredBinaryValue,
} from "@musicociel/repository";
interface StoredFile {
  key: string;
  library: string;
  path: string;
  content: StoredBinaryValue;
}

interface StoredMeta {
  key: string;
  value: string;
}

interface StoredSnapshot {
  key: string;
  bytes: ArrayBuffer;
}

interface StoredFileMetadata {
  key: string;
  path: string;
  sha256: string;
  version?: string;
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

export async function transactionResult<T>(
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
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

export class IndexedDbPublicationStore implements PublicationStore {
  private databasePromise: Promise<IDBDatabase>;

  constructor(
    private readonly library: string,
    databaseName = "musicociel-publications",
  ) {
    this.databasePromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      const request = indexedDB.open(databaseName, 3);
      request.onupgradeneeded = () => {
        const database = request.result;
        for (
          let index = database.objectStoreNames.length - 1;
          index >= 0;
          index -= 1
        ) {
          const name = database.objectStoreNames.item(index);
          if (name) database.deleteObjectStore(name);
        }
        database.createObjectStore("files", { keyPath: "key" });
        database.createObjectStore("meta", { keyPath: "key" });
        database.createObjectStore("snapshots", { keyPath: "key" });
        database.createObjectStore("fileMetadata", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open IndexedDB"));
    });
  }

  async get(path: string) {
    const database = await this.databasePromise;
    const transaction = database.transaction(
      ["files", "fileMetadata"],
      "readonly",
    );
    const fileRequest = transaction
      .objectStore("files")
      .get(this.fileKey(path));
    const metadataRequest = transaction
      .objectStore("fileMetadata")
      .get(this.fileKey(path));
    const results = await Promise.all([
      requestResult(fileRequest),
      requestResult(metadataRequest),
      transactionComplete(transaction),
    ]);
    const file = results[0] as StoredFile | undefined;
    const metadata = results[1] as StoredFileMetadata | undefined;
    if (!file || !metadata) return undefined;
    return {
      bytes: await readStoredBinaryValue(file.content),
      sha256: metadata.sha256,
      ...(metadata.version ? { version: metadata.version } : {}),
    };
  }

  async getMany(
    paths: readonly string[],
  ): Promise<Map<string, ClientPublicationFile>> {
    const database = await this.databasePromise;
    const transaction = database.transaction(
      ["files", "fileMetadata"],
      "readonly",
    );
    const files = new Map<string, StoredFile>();
    const metadata = new Map<string, StoredFileMetadata>();
    for (const path of paths) {
      const fileRequest = transaction
        .objectStore("files")
        .get(this.fileKey(path));
      fileRequest.onsuccess = () => {
        const file = fileRequest.result as StoredFile | undefined;
        if (file) files.set(path, file);
      };
      const metadataRequest = transaction
        .objectStore("fileMetadata")
        .get(this.fileKey(path));
      metadataRequest.onsuccess = () => {
        const record = metadataRequest.result as StoredFileMetadata | undefined;
        if (record) metadata.set(path, record);
      };
    }
    await transactionComplete(transaction);
    const result = new Map<string, ClientPublicationFile>();
    await Promise.all(
      [...files].map(async ([path, file]) => {
        const info = metadata.get(path);
        if (!info) return;
        result.set(path, {
          bytes: await readStoredBinaryValue(file.content),
          sha256: info.sha256,
          ...(info.version ? { version: info.version } : {}),
        });
      }),
    );
    return result;
  }

  async put(
    path: string,
    bytes: Uint8Array,
    sha256: string,
    version?: string,
  ): Promise<void> {
    const database = await this.databasePromise;
    const transaction = database.transaction(
      ["files", "fileMetadata"],
      "readwrite",
    );
    transaction.objectStore("files").put({
      key: this.fileKey(path),
      library: this.library,
      path,
      content: storeBinaryValue(bytes),
    } satisfies StoredFile);
    transaction.objectStore("fileMetadata").put({
      key: this.fileKey(path),
      path,
      sha256,
      ...(version ? { version } : {}),
    } satisfies StoredFileMetadata);
    await transactionComplete(transaction);
  }

  async delete(path: string): Promise<void> {
    const database = await this.databasePromise;
    const transaction = database.transaction(
      ["files", "fileMetadata"],
      "readwrite",
    );
    transaction.objectStore("files").delete(this.fileKey(path));
    transaction.objectStore("fileMetadata").delete(this.fileKey(path));
    await transactionComplete(transaction);
  }

  async list(): Promise<string[]> {
    return this.listFilePaths();
  }

  async listMetadata() {
    const [stored, paths] = await Promise.all([
      this.listStoredMetadata(),
      this.listFilePaths(),
    ]);
    const byPath = new Map(stored.map((file) => [file.path, file]));
    const metadata = stored.map((file) => ({
      path: file.path,
      sha256: file.sha256,
      ...(file.version ? { version: file.version } : {}),
    }));
    for (const path of paths) {
      if (!byPath.has(path)) metadata.push({ path, sha256: "" });
    }
    return metadata;
  }

  async writeBatch(batch: PublicationBatch): Promise<void> {
    const database = await this.databasePromise;
    const transaction = database.transaction(
      ["files", "meta", "fileMetadata"],
      "readwrite",
    );
    const fileStore = transaction.objectStore("files");
    const metadataStore = transaction.objectStore("fileMetadata");
    for (const file of batch.writes) {
      fileStore.put({
        key: this.fileKey(file.path),
        library: this.library,
        path: file.path,
        content: storeBinaryValue(file.bytes),
      } satisfies StoredFile);
      metadataStore.put({
        key: this.fileKey(file.path),
        path: file.path,
        sha256: file.sha256,
        ...(file.version ? { version: file.version } : {}),
      } satisfies StoredFileMetadata);
    }
    for (const update of batch.versionUpdates) {
      const request = metadataStore.get(this.fileKey(update.path));
      request.onsuccess = () => {
        const existing = request.result as StoredFileMetadata | undefined;
        if (existing) {
          metadataStore.put({
            ...existing,
            version: update.version,
          } satisfies StoredFileMetadata);
        }
      };
    }
    for (const path of batch.removals) {
      fileStore.delete(this.fileKey(path));
      metadataStore.delete(this.fileKey(path));
    }
    const metaStore = transaction.objectStore("meta");
    for (const [key, value] of Object.entries(batch.meta ?? {})) {
      metaStore.put({ key: this.metaKey(key), value } satisfies StoredMeta);
    }
    await transactionComplete(transaction);
  }

  async getMeta(key: string): Promise<string | undefined> {
    const database = await this.databasePromise;
    const transaction = database.transaction("meta", "readonly");
    const record = await transactionResult(
      transaction,
      transaction.objectStore("meta").get(this.metaKey(key)),
    );
    return (record as StoredMeta | undefined)?.value;
  }

  async putMeta(key: string, value: string): Promise<void> {
    const database = await this.databasePromise;
    const transaction = database.transaction("meta", "readwrite");
    await transactionResult(
      transaction,
      transaction.objectStore("meta").put({
        key: this.metaKey(key),
        value,
      } satisfies StoredMeta),
    );
  }

  async getSnapshot(
    commit: string,
    path: string,
  ): Promise<Uint8Array | undefined> {
    const database = await this.databasePromise;
    const transaction = database.transaction("snapshots", "readonly");
    const record = await transactionResult(
      transaction,
      transaction.objectStore("snapshots").get(this.snapshotKey(commit, path)),
    );
    const snapshot = record as StoredSnapshot | undefined;
    return snapshot ? new Uint8Array(snapshot.bytes) : undefined;
  }

  async putSnapshot(
    commit: string,
    path: string,
    bytes: Uint8Array,
  ): Promise<void> {
    const database = await this.databasePromise;
    const transaction = database.transaction("snapshots", "readwrite");
    await transactionResult(
      transaction,
      transaction.objectStore("snapshots").put({
        key: this.snapshotKey(commit, path),
        bytes: copyBuffer(bytes),
      } satisfies StoredSnapshot),
    );
  }

  async close(): Promise<void> {
    (await this.databasePromise).close();
  }

  private async listFilePaths(): Promise<string[]> {
    const database = await this.databasePromise;
    const transaction = database.transaction("files", "readonly");
    const keys = await transactionResult(
      transaction,
      transaction.objectStore("files").getAllKeys(),
    );
    const prefix = `${this.library}\0`;
    return keys.flatMap((key) =>
      typeof key === "string" && key.startsWith(prefix)
        ? [key.slice(prefix.length)]
        : [],
    );
  }

  private async listStoredMetadata(): Promise<StoredFileMetadata[]> {
    const database = await this.databasePromise;
    const transaction = database.transaction("fileMetadata", "readonly");
    const records = (await transactionResult(
      transaction,
      transaction.objectStore("fileMetadata").getAll(),
    )) as StoredFileMetadata[];
    const prefix = `${this.library}\0`;
    return records.filter(
      (record) =>
        record.key.startsWith(prefix) &&
        typeof record.path === "string" &&
        typeof record.sha256 === "string",
    );
  }

  private fileKey(path: string): string {
    return `${this.library}\0${path}`;
  }

  private metaKey(key: string): string {
    return `${this.library}\0${key}`;
  }

  private snapshotKey(commit: string, path: string): string {
    return `${this.library}\0${commit}\0${path}`;
  }
}

export interface ClientPublicationFile {
  bytes: Uint8Array<ArrayBuffer>;
  sha256: string;
  version?: string;
}

export interface ClientPublicationStore extends PublicationStore {
  get(path: string): Promise<ClientPublicationFile | undefined>;
  getMany?(
    paths: readonly string[],
  ): Promise<Map<string, ClientPublicationFile>>;
  getSnapshot(commit: string, path: string): Promise<Uint8Array | undefined>;
  putSnapshot(commit: string, path: string, bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export async function createPublicationStore(
  library: string,
  options?: {
    databaseName?: string;
  },
): Promise<IndexedDbPublicationStore> {
  return new IndexedDbPublicationStore(library, options?.databaseName);
}

export class BrowserPublicationStore implements ClientPublicationStore {
  private readonly delegatePromise: Promise<IndexedDbPublicationStore>;

  constructor(
    readonly library: string,
    options?: {
      databaseName?: string;
    },
  ) {
    this.delegatePromise = createPublicationStore(library, options);
  }

  async get(path: string) {
    return (await this.delegatePromise).get(path);
  }

  async getMany(
    paths: readonly string[],
  ): Promise<Map<string, ClientPublicationFile>> {
    return (await this.delegatePromise).getMany(paths);
  }

  async put(
    path: string,
    bytes: Uint8Array,
    sha256: string,
    version?: string,
  ): Promise<void> {
    return (await this.delegatePromise).put(path, bytes, sha256, version);
  }

  async delete(path: string): Promise<void> {
    return (await this.delegatePromise).delete(path);
  }

  async list(): Promise<string[]> {
    return (await this.delegatePromise).list();
  }

  async listMetadata() {
    return (await this.delegatePromise).listMetadata();
  }

  async writeBatch(batch: PublicationBatch): Promise<void> {
    return (await this.delegatePromise).writeBatch(batch);
  }

  async getMeta(key: string): Promise<string | undefined> {
    return (await this.delegatePromise).getMeta(key);
  }

  async putMeta(key: string, value: string): Promise<void> {
    return (await this.delegatePromise).putMeta(key, value);
  }

  async getSnapshot(
    commit: string,
    path: string,
  ): Promise<Uint8Array | undefined> {
    return (await this.delegatePromise).getSnapshot(commit, path);
  }

  async putSnapshot(
    commit: string,
    path: string,
    bytes: Uint8Array,
  ): Promise<void> {
    return (await this.delegatePromise).putSnapshot(commit, path, bytes);
  }

  async close(): Promise<void> {
    return (await this.delegatePromise).close();
  }
}

let projectorImageDatabase: Promise<IDBDatabase> | undefined;

function openProjectorImageDatabase(): Promise<IDBDatabase> {
  projectorImageDatabase ??= new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("IndexedDB is unavailable"));
      return;
    }
    const request = indexedDB.open("musicociel-projector-settings", 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("images"))
        request.result.createObjectStore("images", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open projector storage"));
  });
  return projectorImageDatabase;
}

export async function getProjectorImage(): Promise<Blob | undefined> {
  const database = await openProjectorImageDatabase();
  const transaction = database.transaction("images", "readonly");
  const record = await transactionResult(
    transaction,
    transaction.objectStore("images").get("local"),
  );
  return (record as { key: string; blob: Blob } | undefined)?.blob;
}

export async function putProjectorImage(blob: Blob): Promise<void> {
  const database = await openProjectorImageDatabase();
  const transaction = database.transaction("images", "readwrite");
  await transactionResult(
    transaction,
    transaction.objectStore("images").put({ key: "local", blob }),
  );
}

export async function deleteProjectorImage(): Promise<void> {
  const database = await openProjectorImageDatabase();
  const transaction = database.transaction("images", "readwrite");
  await transactionResult(
    transaction,
    transaction.objectStore("images").delete("local"),
  );
}
