import type {
  PublicationBatch,
  PublicationStore,
} from "@musicociel/publication/client";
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
      const request = indexedDB.open(databaseName, 2);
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
    return file && metadata
      ? {
          bytes: new Uint8Array(file.bytes),
          sha256: metadata.sha256,
          ...(metadata.version ? { version: metadata.version } : {}),
        }
      : undefined;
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
    for (const [path, file] of files) {
      const info = metadata.get(path);
      if (!info) continue;
      result.set(path, {
        bytes: new Uint8Array(file.bytes),
        sha256: info.sha256,
        ...(info.version ? { version: info.version } : {}),
      });
    }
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
      bytes: copyBuffer(bytes),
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
        bytes: copyBuffer(file.bytes),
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

interface OpfsPublicationIndex {
  files: Record<string, { sha256: string; version?: string }>;
  meta: Record<string, string>;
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

  async getMany(
    paths: readonly string[],
  ): Promise<Map<string, ClientPublicationFile>> {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      const result = new Map<string, ClientPublicationFile>();
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < paths.length) {
          const path = paths[next]!;
          next += 1;
          const info = index.files[path];
          if (!info) continue;
          try {
            const raw = await this.repo.read(this.filePath(path));
            const bytes = new Uint8Array(raw.byteLength);
            bytes.set(raw);
            result.set(path, {
              bytes,
              sha256: info.sha256,
              ...(info.version ? { version: info.version } : {}),
            });
          } catch {
            // Missing files are omitted from the result.
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(6, paths.length) }, () => worker()),
      );
      return result;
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

  async listMetadata() {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      return Object.entries(index.files).map(([path, info]) => ({
        path,
        sha256: info.sha256,
        ...(info.version ? { version: info.version } : {}),
      }));
    });
  }

  async writeBatch(batch: PublicationBatch): Promise<void> {
    return this.enqueue(async () => {
      const changes = [
        ...batch.writes.map((file) => ({
          path: this.filePath(file.path),
          content: file.bytes,
        })),
        ...batch.removals.map((path) => ({
          path: this.filePath(path),
          delete: true as const,
        })),
      ];
      if (changes.length) {
        const lanes: (typeof changes)[] = Array.from(
          { length: Math.min(6, changes.length) },
          () => [],
        );
        changes.forEach((change, index) =>
          lanes[index % lanes.length]!.push(change),
        );
        await Promise.all(lanes.map((lane) => this.repo.write(lane)));
      }
      const index = await this.readIndex();
      for (const file of batch.writes) {
        index.files[file.path] = {
          sha256: file.sha256,
          ...(file.version ? { version: file.version } : {}),
        };
      }
      for (const update of batch.versionUpdates) {
        const info = index.files[update.path];
        if (info) info.version = update.version;
      }
      for (const path of batch.removals) delete index.files[path];
      for (const [key, value] of Object.entries(batch.meta ?? {}))
        index.meta[key] = value;
      await this.writeIndex(index);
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

  async getMany(
    paths: readonly string[],
  ): Promise<Map<string, ClientPublicationFile>> {
    const delegate = await this.delegatePromise;
    if (delegate.getMany) return delegate.getMany(paths);
    const result = new Map<string, ClientPublicationFile>();
    await Promise.all(
      paths.map(async (path) => {
        const file = await delegate.get(path);
        if (file) result.set(path, file);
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
