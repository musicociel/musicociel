import { triggerBrowserDownload } from "./download.js";
import {
  disambiguateFileName,
  isIgnoredDirectoryName,
  isIgnoredFileName,
  normalizeRepositoryPath,
} from "./path.js";
import {
  toBytes,
  toText,
  type RepositoryBackend,
  type RepositoryCapabilities,
  type RepositoryEntry,
  type RepositoryFileChange,
} from "./types.js";

export type FsPermissionState = "granted" | "denied" | "prompt";

export interface FsWritableFileStream {
  write(data: Uint8Array | Blob | string): Promise<void>;
  close(): Promise<void>;
}

export interface FsHandleBase {
  readonly kind: "file" | "directory";
  readonly name: string;
  queryPermission?(options?: {
    mode?: "read" | "readwrite";
  }): Promise<FsPermissionState>;
  requestPermission?(options?: {
    mode?: "read" | "readwrite";
  }): Promise<FsPermissionState>;
  isSameEntry?(other: FsHandleBase): Promise<boolean>;
}

export interface FsFileHandle extends FsHandleBase {
  readonly kind: "file";
  getFile(): Promise<{
    readonly name: string;
    readonly size: number;
    readonly lastModified: number;
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
  createWritable(): Promise<FsWritableFileStream>;
}

export interface FsDirectoryHandle extends FsHandleBase {
  readonly kind: "directory";
  entries(): AsyncIterableIterator<[string, FsFileHandle | FsDirectoryHandle]>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FsFileHandle>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FsDirectoryHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  resolve?(possibleDescendant: FsHandleBase): Promise<string[] | null>;
}

interface FsPickerWindow {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    excludeAcceptAllOption?: boolean;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<FsFileHandle[]>;
  showDirectoryPicker?: (options?: {
    mode?: "read" | "readwrite";
    id?: string;
  }) => Promise<FsDirectoryHandle>;
}

export function supportsOpenFilePicker(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof (window as unknown as FsPickerWindow).showOpenFilePicker ===
      "function"
  );
}

export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof (window as unknown as FsPickerWindow).showDirectoryPicker ===
      "function"
  );
}

export async function ensureHandlePermission(
  handle: FsHandleBase,
  mode: "read" | "readwrite",
): Promise<boolean> {
  if (typeof handle.queryPermission === "function") {
    const current = await handle.queryPermission({ mode });
    if (current === "granted") return true;
  }
  if (typeof handle.requestPermission === "function") {
    const requested = await handle.requestPermission({ mode });
    return requested === "granted";
  }
  return true;
}

export async function pickLocalFiles(options?: {
  multiple?: boolean;
  types?: Array<{
    description?: string;
    accept: Record<string, string[]>;
  }>;
}): Promise<FsFileHandle[] | null> {
  if (!supportsOpenFilePicker()) return null;
  const picker = (window as unknown as FsPickerWindow).showOpenFilePicker!;
  try {
    return await picker({
      multiple: options?.multiple ?? true,
      ...(options?.types ? { types: options.types } : {}),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return [];
    }
    throw error;
  }
}

export async function pickLocalDirectory(options?: {
  mode?: "read" | "readwrite";
  id?: string;
}): Promise<FsDirectoryHandle | null> {
  if (!supportsDirectoryPicker()) return null;
  const picker = (window as unknown as FsPickerWindow).showDirectoryPicker!;
  try {
    return await picker({
      mode: options?.mode ?? "readwrite",
      ...(options?.id ? { id: options.id } : {}),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return null;
    }
    throw error;
  }
}

export class FileSystemFolderRepository implements RepositoryBackend {
  readonly kind = "fs-folder" as const;
  readonly access = "write" as const;
  readonly capabilities: RepositoryCapabilities = {
    write: true,
    delete: true,
    history: false,
    sync: false,
    watch: false,
  };

  constructor(
    readonly id: string,
    readonly name: string,
    readonly handle: FsDirectoryHandle,
  ) {}

  async list(): Promise<RepositoryEntry[]> {
    const granted = await ensureHandlePermission(this.handle, "read");
    if (!granted) throw new Error("Folder read permission denied");
    const entries: RepositoryEntry[] = [];
    const walk = async (dir: FsDirectoryHandle, prefix: string) => {
      for await (const [entryName, entryHandle] of dir.entries()) {
        if (entryHandle.kind === "directory") {
          if (isIgnoredDirectoryName(entryName)) continue;
          await walk(
            entryHandle,
            prefix ? `${prefix}/${entryName}` : entryName,
          );
        } else {
          if (isIgnoredFileName(entryName)) continue;
          const file = await entryHandle.getFile();
          entries.push({
            path: prefix ? `${prefix}/${entryName}` : entryName,
            size: file.size,
            lastModified: file.lastModified,
          });
        }
      }
    };
    await walk(this.handle, "");
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }

  private async resolveParent(
    path: string,
    create: boolean,
  ): Promise<{ parent: FsDirectoryHandle; fileName: string }> {
    const normalized = normalizeRepositoryPath(path);
    const segments = normalized.split("/");
    const fileName = segments.pop()!;
    let current = this.handle;
    for (const segment of segments) {
      current = await current.getDirectoryHandle(segment, { create });
    }
    return { parent: current, fileName };
  }

  async read(rawPath: string): Promise<Uint8Array> {
    const granted = await ensureHandlePermission(this.handle, "read");
    if (!granted) throw new Error("Folder read permission denied");
    const { parent, fileName } = await this.resolveParent(rawPath, false);
    const fileHandle = await parent.getFileHandle(fileName, { create: false });
    const file = await fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async readText(path: string): Promise<string> {
    return toText(await this.read(path));
  }

  async exists(rawPath: string): Promise<boolean> {
    try {
      const { parent, fileName } = await this.resolveParent(rawPath, false);
      await parent.getFileHandle(fileName, { create: false });
      return true;
    } catch {
      return false;
    }
  }

  async write(changes: readonly RepositoryFileChange[]): Promise<void> {
    if (!changes.length) return;
    const granted = await ensureHandlePermission(this.handle, "readwrite");
    if (!granted) throw new Error("Folder write permission denied");
    for (const change of changes) {
      if ("delete" in change) {
        const { parent, fileName } = await this.resolveParent(
          change.path,
          false,
        );
        await parent.removeEntry(fileName);
      } else {
        const { parent, fileName } = await this.resolveParent(
          change.path,
          true,
        );
        const fileHandle = await parent.getFileHandle(fileName, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        try {
          await writable.write(toBytes(change.content));
        } finally {
          await writable.close();
        }
      }
    }
  }

  async delete(rawPath: string): Promise<void> {
    await this.write([{ path: rawPath, delete: true }]);
  }

  async resolveHandlePath(fileHandle: FsFileHandle): Promise<string | null> {
    if (typeof this.handle.resolve !== "function") return null;
    try {
      const segments = await this.handle.resolve(fileHandle);
      if (!segments || !segments.length) return null;
      return normalizeRepositoryPath(segments.join("/"));
    } catch {
      return null;
    }
  }
}

export interface SnapshotFileInput {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly lastModified?: number;
}

export class SnapshotFolderRepository implements RepositoryBackend {
  readonly kind = "snapshot-folder" as const;
  readonly access = "read" as const;
  readonly capabilities: RepositoryCapabilities = {
    write: false,
    delete: false,
    history: false,
    sync: false,
    watch: false,
    downloadOnSave: true,
  };

  private files = new Map<
    string,
    { bytes: Uint8Array; lastModified?: number }
  >();

  constructor(
    readonly id: string,
    readonly name: string,
    initialFiles: readonly SnapshotFileInput[] = [],
  ) {
    for (const item of initialFiles) {
      const path = normalizeRepositoryPath(item.path);
      this.files.set(path, {
        bytes: new Uint8Array(item.bytes),
        ...(item.lastModified !== undefined
          ? { lastModified: item.lastModified }
          : {}),
      });
    }
  }

  static async fromFileList(
    id: string,
    files: Iterable<{
      readonly name: string;
      readonly webkitRelativePath?: string;
      readonly lastModified?: number;
      arrayBuffer(): Promise<ArrayBuffer>;
    }>,
  ): Promise<SnapshotFolderRepository> {
    const items: SnapshotFileInput[] = [];
    let rootName = "Folder";
    for (const file of files) {
      const rel = file.webkitRelativePath || file.name;
      const parts = rel.split("/").filter(Boolean);
      if (parts.length > 1) {
        rootName = parts[0]!;
        const inner = parts.slice(1);
        if (
          inner.some(
            (segment, idx) =>
              (idx < inner.length - 1 && isIgnoredDirectoryName(segment)) ||
              (idx === inner.length - 1 && isIgnoredFileName(segment)),
          )
        ) {
          continue;
        }
        items.push({
          path: inner.join("/"),
          bytes: new Uint8Array(await file.arrayBuffer()),
          ...(file.lastModified !== undefined
            ? { lastModified: file.lastModified }
            : {}),
        });
      } else if (parts.length === 1 && !isIgnoredFileName(parts[0]!)) {
        items.push({
          path: parts[0]!,
          bytes: new Uint8Array(await file.arrayBuffer()),
          ...(file.lastModified !== undefined
            ? { lastModified: file.lastModified }
            : {}),
        });
      }
    }
    return new SnapshotFolderRepository(id, rootName, items);
  }

  async list(): Promise<RepositoryEntry[]> {
    return [...this.files.entries()]
      .map(([path, entry]) => ({
        path,
        size: entry.bytes.byteLength,
        ...(entry.lastModified !== undefined
          ? { lastModified: entry.lastModified }
          : {}),
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async read(rawPath: string): Promise<Uint8Array> {
    const path = normalizeRepositoryPath(rawPath);
    const entry = this.files.get(path);
    if (!entry) throw new Error(`File not found: ${path}`);
    return new Uint8Array(entry.bytes);
  }

  async readText(path: string): Promise<string> {
    return toText(await this.read(path));
  }

  async exists(rawPath: string): Promise<boolean> {
    return this.files.has(normalizeRepositoryPath(rawPath));
  }

  async write(): Promise<void> {
    throw new Error("Snapshot folder is read-only");
  }

  async delete(): Promise<void> {
    throw new Error("Snapshot folder is read-only");
  }
}

export interface LocalFileRecord {
  readonly path: string;
  readonly handle?: FsFileHandle;
  bytes: Uint8Array;
  lastModified?: number;
}

export class LocalFilesRepository implements RepositoryBackend {
  readonly kind = "local-files" as const;
  readonly access = "write" as const;
  readonly capabilities: RepositoryCapabilities = {
    write: true,
    delete: true,
    history: false,
    sync: false,
    watch: false,
    downloadOnSave: true,
  };

  private records = new Map<string, LocalFileRecord>();
  private onDownloadFallback: (path: string, bytes: Uint8Array) => void;

  constructor(
    readonly id = "local-files",
    readonly name = "Opened files",
    options?: {
      onDownloadFallback?: (path: string, bytes: Uint8Array) => void;
    },
  ) {
    this.onDownloadFallback =
      options?.onDownloadFallback ??
      ((path, bytes) => {
        const filename = path.split("/").at(-1) ?? path;
        triggerBrowserDownload(filename, bytes);
      });
  }

  async addHandle(handle: FsFileHandle): Promise<string> {
    for (const [existingPath, record] of this.records) {
      if (record.handle && typeof record.handle.isSameEntry === "function") {
        if (await record.handle.isSameEntry(handle)) {
          const file = await handle.getFile();
          record.bytes = new Uint8Array(await file.arrayBuffer());
          record.lastModified = file.lastModified;
          return existingPath;
        }
      }
    }
    const file = await handle.getFile();
    const path = disambiguateFileName(
      handle.name,
      new Set(this.records.keys()),
    );
    this.records.set(path, {
      path,
      handle,
      bytes: new Uint8Array(await file.arrayBuffer()),
      lastModified: file.lastModified,
    });
    return path;
  }

  addBlob(name: string, bytes: Uint8Array, lastModified = Date.now()): string {
    const path = disambiguateFileName(name, new Set(this.records.keys()));
    this.records.set(path, {
      path,
      bytes: new Uint8Array(bytes),
      lastModified,
    });
    return path;
  }

  get size(): number {
    return this.records.size;
  }

  clear(): void {
    this.records.clear();
  }

  hasFileHandle(rawPath: string): boolean {
    const path = normalizeRepositoryPath(rawPath);
    return Boolean(this.records.get(path)?.handle);
  }

  getFileHandle(rawPath: string): FsFileHandle | undefined {
    const path = normalizeRepositoryPath(rawPath);
    return this.records.get(path)?.handle;
  }

  async list(): Promise<RepositoryEntry[]> {
    return [...this.records.values()]
      .map((record) => ({
        path: record.path,
        size: record.bytes.byteLength,
        ...(record.lastModified !== undefined
          ? { lastModified: record.lastModified }
          : {}),
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async read(rawPath: string): Promise<Uint8Array> {
    const path = normalizeRepositoryPath(rawPath);
    const record = this.records.get(path);
    if (!record) throw new Error(`File not found: ${path}`);
    if (record.handle) {
      const granted = await ensureHandlePermission(record.handle, "read");
      if (granted) {
        const file = await record.handle.getFile();
        record.bytes = new Uint8Array(await file.arrayBuffer());
        record.lastModified = file.lastModified;
      }
    }
    return new Uint8Array(record.bytes);
  }

  async readText(path: string): Promise<string> {
    return toText(await this.read(path));
  }

  async exists(rawPath: string): Promise<boolean> {
    return this.records.has(normalizeRepositoryPath(rawPath));
  }

  async write(changes: readonly RepositoryFileChange[]): Promise<void> {
    for (const change of changes) {
      const path = normalizeRepositoryPath(change.path);
      if ("delete" in change) {
        this.records.delete(path);
        continue;
      }
      const bytes = toBytes(change.content);
      const existing = this.records.get(path);
      if (existing?.handle) {
        const granted = await ensureHandlePermission(
          existing.handle,
          "readwrite",
        );
        if (!granted) throw new Error("File write permission denied");
        const writable = await existing.handle.createWritable();
        try {
          await writable.write(bytes);
        } finally {
          await writable.close();
        }
        existing.bytes = new Uint8Array(bytes);
        existing.lastModified = Date.now();
      } else {
        this.records.set(path, {
          path,
          bytes: new Uint8Array(bytes),
          lastModified: Date.now(),
        });
        this.onDownloadFallback(path, bytes);
      }
    }
  }

  async delete(rawPath: string): Promise<void> {
    await this.write([{ path: rawPath, delete: true }]);
  }
}

interface StoredHandleRecord {
  id: string;
  name: string;
  handle: FsDirectoryHandle;
  addedAt: number;
}

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTx(transaction: IDBTransaction): Promise<void> {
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

export class DirectoryHandleStore {
  private dbPromise: Promise<IDBDatabase>;

  constructor(databaseName = "musicociel-local-handles") {
    this.dbPromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("folders")) {
          db.createObjectStore("folders", { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open handle store"));
    });
  }

  async list(): Promise<StoredHandleRecord[]> {
    const db = await this.dbPromise;
    const tx = db.transaction("folders", "readonly");
    const [records] = await Promise.all([
      idbReq(tx.objectStore("folders").getAll()),
      idbTx(tx),
    ]);
    return records as StoredHandleRecord[];
  }

  async put(
    id: string,
    name: string,
    handle: FsDirectoryHandle,
  ): Promise<void> {
    const db = await this.dbPromise;
    const tx = db.transaction("folders", "readwrite");
    tx.objectStore("folders").put({
      id,
      name,
      handle,
      addedAt: Date.now(),
    } satisfies StoredHandleRecord);
    await idbTx(tx);
  }

  async remove(id: string): Promise<void> {
    const db = await this.dbPromise;
    const tx = db.transaction("folders", "readwrite");
    tx.objectStore("folders").delete(id);
    await idbTx(tx);
  }

  async close(): Promise<void> {
    (await this.dbPromise).close();
  }
}
