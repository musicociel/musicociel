import type { PublicationStore } from "@musicociel/publication/client";
import {
  OpfsRepository,
  supportsOpfs,
  type OpfsDirectoryProvider,
} from "@musicociel/repository";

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

interface OpfsPublicationIndex {
  files: Record<string, { sha256: string; version?: string }>;
  meta: Record<string, string>;
}

export interface ClientPublicationStore extends PublicationStore {
  get(path: string): Promise<
    | {
        bytes: Uint8Array<ArrayBuffer>;
        sha256: string;
        version?: string;
      }
    | undefined
  >;
  getSnapshot(commit: string, path: string): Promise<Uint8Array | undefined>;
  putSnapshot(commit: string, path: string, bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

const opfsStoreQueues = new Map<string, Promise<unknown>>();

export class OpfsPublicationStore implements ClientPublicationStore {
  private readonly repo: OpfsRepository;
  private readonly indexPath = "_index.json";

  constructor(
    readonly library: string,
    options?: { getDirectory?: OpfsDirectoryProvider },
  ) {
    this.repo = new OpfsRepository(library, library, {
      prefix: ["musicociel", "publications"],
      ...(options?.getDirectory ? { getDirectory: options.getDirectory } : {}),
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const previous = opfsStoreQueues.get(this.library) ?? Promise.resolve();
    const run = previous.then(task, task);
    opfsStoreQueues.set(
      this.library,
      run.catch(() => {}),
    );
    return run;
  }

  private async readIndex(): Promise<OpfsPublicationIndex> {
    try {
      const text = await this.repo.readText(this.indexPath);
      const parsed = JSON.parse(text) as Partial<OpfsPublicationIndex>;
      return {
        files:
          parsed.files && typeof parsed.files === "object" ? parsed.files : {},
        meta: parsed.meta && typeof parsed.meta === "object" ? parsed.meta : {},
      };
    } catch {
      return { files: {}, meta: {} };
    }
  }

  private async writeIndex(index: OpfsPublicationIndex): Promise<void> {
    await this.repo.write([
      { path: this.indexPath, content: JSON.stringify(index) },
    ]);
  }

  private filePath(path: string): string {
    return `files/${path}`;
  }

  private snapshotPath(commit: string, path: string): string {
    return `snapshots/${commit}/${path}`;
  }

  async get(path: string) {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      const info = index.files[path];
      if (!info) return undefined;
      try {
        const raw = await this.repo.read(this.filePath(path));
        const bytes = new Uint8Array(raw.byteLength);
        bytes.set(raw);
        return {
          bytes,
          sha256: info.sha256,
          ...(info.version ? { version: info.version } : {}),
        };
      } catch {
        return undefined;
      }
    });
  }

  async put(
    path: string,
    bytes: Uint8Array,
    sha256: string,
    version?: string,
  ): Promise<void> {
    return this.enqueue(async () => {
      await this.repo.write([{ path: this.filePath(path), content: bytes }]);
      const index = await this.readIndex();
      index.files[path] = {
        sha256,
        ...(version ? { version } : {}),
      };
      await this.writeIndex(index);
    });
  }

  async delete(path: string): Promise<void> {
    return this.enqueue(async () => {
      await this.repo.delete(this.filePath(path));
      const index = await this.readIndex();
      if (path in index.files) {
        delete index.files[path];
        await this.writeIndex(index);
      }
    });
  }

  async list(): Promise<string[]> {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      return Object.keys(index.files).sort((a, b) => a.localeCompare(b));
    });
  }

  async getMeta(key: string): Promise<string | undefined> {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      return index.meta[key];
    });
  }

  async putMeta(key: string, value: string): Promise<void> {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      index.meta[key] = value;
      await this.writeIndex(index);
    });
  }

  async getSnapshot(
    commit: string,
    path: string,
  ): Promise<Uint8Array<ArrayBuffer> | undefined> {
    return this.enqueue(async () => {
      try {
        const raw = await this.repo.read(this.snapshotPath(commit, path));
        const bytes = new Uint8Array(raw.byteLength);
        bytes.set(raw);
        return bytes;
      } catch {
        return undefined;
      }
    });
  }

  async putSnapshot(
    commit: string,
    path: string,
    bytes: Uint8Array,
  ): Promise<void> {
    return this.enqueue(async () => {
      await this.repo.write([
        { path: this.snapshotPath(commit, path), content: bytes },
      ]);
    });
  }

  async close(): Promise<void> {
    await (opfsStoreQueues.get(this.library) ?? Promise.resolve()).catch(
      () => {},
    );
  }
}

export async function createPublicationStore(
  library: string,
  options?: {
    preferOpfs?: boolean;
    getDirectory?: OpfsDirectoryProvider;
    databaseName?: string;
  },
): Promise<OpfsPublicationStore | IndexedDbPublicationStore> {
  if (
    options?.preferOpfs !== false &&
    (await supportsOpfs(
      options?.getDirectory
        ? { getDirectory: options.getDirectory }
        : undefined,
    ))
  ) {
    return new OpfsPublicationStore(
      library,
      options?.getDirectory
        ? { getDirectory: options.getDirectory }
        : undefined,
    );
  }
  return new IndexedDbPublicationStore(library, options?.databaseName);
}

export class BrowserPublicationStore implements ClientPublicationStore {
  private readonly delegatePromise: Promise<
    OpfsPublicationStore | IndexedDbPublicationStore
  >;

  constructor(
    readonly library: string,
    options?: {
      preferOpfs?: boolean;
      getDirectory?: OpfsDirectoryProvider;
      databaseName?: string;
    },
  ) {
    this.delegatePromise = createPublicationStore(library, options);
  }

  async get(path: string) {
    return (await this.delegatePromise).get(path);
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
