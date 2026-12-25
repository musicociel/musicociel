import type { PublicationStore } from "@musicociel/publication/client";

interface StoredFile {
  key: string;
  library: string;
  path: string;
  bytes: ArrayBuffer;
  sha256: string;
  version?: string;
}

interface StoredMeta {
  key: string;
  value: string;
}

interface StoredSnapshot {
  key: string;
  bytes: ArrayBuffer;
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
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("files"))
          database.createObjectStore("files", { keyPath: "key" });
        if (!database.objectStoreNames.contains("meta"))
          database.createObjectStore("meta", { keyPath: "key" });
        if (!database.objectStoreNames.contains("snapshots"))
          database.createObjectStore("snapshots", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open IndexedDB"));
    });
  }

  async get(path: string) {
    const database = await this.databasePromise;
    const transaction = database.transaction("files", "readonly");
    const record = await transactionResult(
      transaction,
      transaction.objectStore("files").get(this.fileKey(path)),
    );
    const file = record as StoredFile | undefined;
    return file
      ? {
          bytes: new Uint8Array(file.bytes),
          sha256: file.sha256,
          ...(file.version ? { version: file.version } : {}),
        }
      : undefined;
  }

  async put(
    path: string,
    bytes: Uint8Array,
    sha256: string,
    version?: string,
  ): Promise<void> {
    const database = await this.databasePromise;
    const transaction = database.transaction("files", "readwrite");
    await transactionResult(
      transaction,
      transaction.objectStore("files").put({
        key: this.fileKey(path),
        library: this.library,
        path,
        bytes: copyBuffer(bytes),
        sha256,
        ...(version ? { version } : {}),
      } satisfies StoredFile),
    );
  }

  async delete(path: string): Promise<void> {
    const database = await this.databasePromise;
    const transaction = database.transaction("files", "readwrite");
    await transactionResult(
      transaction,
      transaction.objectStore("files").delete(this.fileKey(path)),
    );
  }

  async list(): Promise<string[]> {
    const database = await this.databasePromise;
    const transaction = database.transaction("files", "readonly");
    const records = (await transactionResult(
      transaction,
      transaction.objectStore("files").getAll(),
    )) as StoredFile[];
    return records
      .filter((file) => file.library === this.library)
      .map((file) => file.path);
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
