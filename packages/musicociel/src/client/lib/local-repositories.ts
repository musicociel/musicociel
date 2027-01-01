import {
  DirectoryHandleStore,
  FileSystemFolderRepository,
  IndexedDbRepository,
  LocalFilesRepository,
  SnapshotFolderRepository,
  ensureHandlePermission,
  pickLocalDirectory,
  pickLocalFiles,
  supportsDirectoryPicker,
  supportsOpenFilePicker,
  type FsFileHandle,
  type RepositoryBackend,
  type RepositoryKind,
} from "@musicociel/repository";
import { v4 as randomUuidV4 } from "uuid";
import * as m from "./paraglide/messages.js";

export const BROWSER_LOCAL_LIBRARY_ID = "local:library";
export const OPENED_FILES_LIBRARY_ID = "local:files";
export const LOCAL_FOLDER_PREFIX = "local:folder:";

export const LOCAL_FILE_ACCEPT =
  ".cho,.chordpro,.chopro,.crd,.pro,.abc,.nwctxt,.opensong,.xml,.musicociel,.txt";

const LOCAL_LIBRARY_NAMES_STORAGE_KEY = "musicociel.localLibraryNames.v1";

function defaultStorage(): Storage | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function readLocalLibraryDisplayNames(
  storage: Storage | undefined = defaultStorage(),
): Record<string, string> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(LOCAL_LIBRARY_NAMES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && entry[1].trim().length > 0,
      ),
    );
  } catch {
    return {};
  }
}

function setLocalLibraryDisplayName(
  id: string,
  name: string,
  storage: Storage | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const names = readLocalLibraryDisplayNames(storage);
    const trimmed = name.trim();
    if (trimmed) names[id] = trimmed;
    else delete names[id];
    storage.setItem(LOCAL_LIBRARY_NAMES_STORAGE_KEY, JSON.stringify(names));
  } catch {
    // Ignore storage quota errors.
  }
}

export interface LocalLibraryDescriptor {
  id: string;
  name: string;
  kind: RepositoryKind;
  canEdit: boolean;
  canDelete: boolean;
  permissionNeeded: boolean;
  backend: RepositoryBackend;
}

export interface OpenedLocalFile {
  library: string;
  path: string;
}

export function isLocalLibraryId(id: string | undefined): boolean {
  if (!id) return false;
  return (
    id === BROWSER_LOCAL_LIBRARY_ID ||
    id === OPENED_FILES_LIBRARY_ID ||
    id.startsWith(LOCAL_FOLDER_PREFIX)
  );
}

export function isLocalFolderId(id: string | undefined): boolean {
  return Boolean(id?.startsWith(LOCAL_FOLDER_PREFIX));
}

function makeFolderId(): string {
  return `${LOCAL_FOLDER_PREFIX}${randomUuidV4()}`;
}

export class LocalRepositoryManager {
  private readonly browserLibrary: IndexedDbRepository;
  private readonly openedFiles: LocalFilesRepository;
  private readonly folders = new Map<
    string,
    {
      backend: FileSystemFolderRepository | SnapshotFolderRepository;
      permissionNeeded: boolean;
    }
  >();
  private readonly handleStore: DirectoryHandleStore;
  private readonly storage?: Storage;
  private readonly listeners = new Set<() => void>();
  private initialized = false;
  private initPromise?: Promise<void>;

  constructor(options?: {
    dbName?: string;
    handleDbName?: string;
    storage?: Storage;
  }) {
    this.storage = options?.storage ?? defaultStorage();
    this.browserLibrary = new IndexedDbRepository(
      BROWSER_LOCAL_LIBRARY_ID,
      "Local",
      options?.dbName,
    );
    this.openedFiles = new LocalFilesRepository(
      OPENED_FILES_LIBRARY_ID,
      "Opened files",
    );
    this.handleStore = new DirectoryHandleStore(options?.handleDbName);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.initializeAll().finally(() => {
        this.initialized = true;
      });
    }
    await this.initPromise;
  }

  private async initializeAll(): Promise<void> {
    await this.loadPersistedFolders();
  }

  private async loadPersistedFolders(): Promise<void> {
    if (typeof indexedDB === "undefined") return;
    try {
      const records = await this.handleStore.list();
      for (const record of records) {
        if (this.folders.has(record.id)) continue;
        let state: "granted" | "denied" | "prompt" = "prompt";
        try {
          state = record.handle.queryPermission
            ? await record.handle.queryPermission({ mode: "readwrite" })
            : "granted";
          if (state !== "granted" && record.handle.queryPermission) {
            state = await record.handle.queryPermission({ mode: "read" });
          }
        } catch {
          state = "prompt";
        }
        const backend = new FileSystemFolderRepository(
          record.id,
          record.name,
          record.handle,
        );
        this.folders.set(record.id, {
          backend,
          permissionNeeded: state !== "granted",
        });
      }
      if (records.length > 0) this.notify();
    } catch {
      // IndexedDB unavailable or blocked; continue without persisted folder handles.
    }
  }

  get(id: string): RepositoryBackend | undefined {
    if (id === BROWSER_LOCAL_LIBRARY_ID) return this.browserLibrary;
    if (id === OPENED_FILES_LIBRARY_ID) return this.openedFiles;
    return this.folders.get(id)?.backend;
  }

  getBrowserLibrary(): IndexedDbRepository {
    return this.browserLibrary;
  }

  getOpenedFilesRepository(): LocalFilesRepository {
    return this.openedFiles;
  }

  isFolderPermissionNeeded(id: string): boolean {
    return this.folders.get(id)?.permissionNeeded ?? false;
  }

  listDescriptors(options: {
    browserLibraries: boolean;
    localFiles: boolean;
    browserLibraryLabel?: string;
    openedFilesLabel?: string;
  }): LocalLibraryDescriptor[] {
    const result: LocalLibraryDescriptor[] = [];
    const displayNames = readLocalLibraryDisplayNames(this.storage);
    if (options.browserLibraries) {
      result.push({
        id: this.browserLibrary.id,
        name:
          displayNames[this.browserLibrary.id] ??
          options.browserLibraryLabel ??
          this.browserLibrary.name,
        kind: this.browserLibrary.kind,
        canEdit: true,
        canDelete: true,
        permissionNeeded: false,
        backend: this.browserLibrary,
      });
    }
    if (options.localFiles) {
      for (const [id, entry] of this.folders) {
        result.push({
          id,
          name: displayNames[id] ?? entry.backend.name,
          kind: entry.backend.kind,
          canEdit: !entry.permissionNeeded && entry.backend.access === "write",
          canDelete:
            !entry.permissionNeeded && entry.backend.capabilities.delete,
          permissionNeeded: entry.permissionNeeded,
          backend: entry.backend,
        });
      }
      if (this.openedFiles.size > 0) {
        result.push({
          id: this.openedFiles.id,
          name:
            displayNames[this.openedFiles.id] ??
            options.openedFilesLabel ??
            this.openedFiles.name,
          kind: this.openedFiles.kind,
          canEdit: true,
          canDelete: true,
          permissionNeeded: false,
          backend: this.openedFiles,
        });
      }
    }
    return result;
  }

  setDisplayName(id: string, name: string): void {
    setLocalLibraryDisplayName(id, name, this.storage);
    this.notify();
  }

  async resolveHandleInMountedFolders(
    handle: FsFileHandle,
  ): Promise<OpenedLocalFile | undefined> {
    await this.init();
    for (const [id, entry] of this.folders) {
      if (
        entry.permissionNeeded ||
        !(entry.backend instanceof FileSystemFolderRepository)
      )
        continue;
      const relative = await entry.backend.resolveHandlePath(handle);
      if (relative) return { library: id, path: relative };
    }
    return undefined;
  }

  async openFileHandles(
    handles: readonly FsFileHandle[],
  ): Promise<OpenedLocalFile[]> {
    const opened: OpenedLocalFile[] = [];
    for (const handle of handles) {
      const mounted = await this.resolveHandleInMountedFolders(handle);
      if (mounted) {
        opened.push(mounted);
        continue;
      }
      const path = await this.openedFiles.addHandle(handle);
      opened.push({ library: OPENED_FILES_LIBRARY_ID, path });
    }
    if (opened.length > 0) this.notify();
    return opened;
  }

  async openFilesFromInput(files: Iterable<File>): Promise<OpenedLocalFile[]> {
    const opened: OpenedLocalFile[] = [];
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const path = this.openedFiles.addBlob(
        file.name,
        bytes,
        file.lastModified,
      );
      opened.push({ library: OPENED_FILES_LIBRARY_ID, path });
    }
    if (opened.length > 0) this.notify();
    return opened;
  }

  async pickAndOpenFiles(): Promise<OpenedLocalFile[]> {
    if (!supportsOpenFilePicker()) return [];
    const handles = await pickLocalFiles({
      multiple: true,
      types: [
        {
          description: m.musicFileTypesDescription(),
          accept: {
            "text/plain": [
              ".cho",
              ".chordpro",
              ".chopro",
              ".crd",
              ".pro",
              ".abc",
              ".nwctxt",
              ".opensong",
              ".musicociel",
              ".txt",
            ],
            "application/xml": [".xml"],
          },
        },
      ],
    });
    if (!handles || handles.length === 0) return [];
    return await this.openFileHandles(handles);
  }

  async pickAndOpenFolder(): Promise<LocalLibraryDescriptor | undefined> {
    if (!supportsDirectoryPicker()) return undefined;
    const handle = await pickLocalDirectory({ mode: "readwrite" });
    if (!handle) return undefined;
    const grantedWrite = await ensureHandlePermission(handle, "readwrite");
    const grantedRead =
      grantedWrite || (await ensureHandlePermission(handle, "read"));
    if (!grantedRead) return undefined;
    const id = makeFolderId();
    const backend = new FileSystemFolderRepository(id, handle.name, handle);
    this.folders.set(id, { backend, permissionNeeded: false });
    try {
      await this.handleStore.put(id, handle.name, handle);
    } catch {
      // Handle persistence is best-effort.
    }
    this.notify();
    return {
      id,
      name: handle.name,
      kind: backend.kind,
      canEdit: backend.access === "write",
      canDelete: backend.capabilities.delete,
      permissionNeeded: false,
      backend,
    };
  }

  async openFolderSnapshot(
    files: Iterable<{
      readonly name: string;
      readonly webkitRelativePath?: string;
      readonly lastModified?: number;
      arrayBuffer(): Promise<ArrayBuffer>;
    }>,
  ): Promise<LocalLibraryDescriptor | undefined> {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return undefined;
    const id = makeFolderId();
    const backend = await SnapshotFolderRepository.fromFileList(id, fileArray);
    this.folders.set(id, { backend, permissionNeeded: false });
    this.notify();
    return {
      id,
      name: backend.name,
      kind: backend.kind,
      canEdit: false,
      canDelete: false,
      permissionNeeded: false,
      backend,
    };
  }

  async requestFolderPermission(id: string): Promise<boolean> {
    const entry = this.folders.get(id);
    if (!entry || !(entry.backend instanceof FileSystemFolderRepository))
      return false;
    const grantedWrite = await ensureHandlePermission(
      entry.backend.handle,
      "readwrite",
    );
    const grantedRead =
      grantedWrite ||
      (await ensureHandlePermission(entry.backend.handle, "read"));
    if (!grantedRead) return false;
    const refreshed = new FileSystemFolderRepository(
      id,
      entry.backend.name,
      entry.backend.handle,
    );
    this.folders.set(id, { backend: refreshed, permissionNeeded: false });
    this.notify();
    return true;
  }

  async unmountFolder(id: string): Promise<void> {
    this.folders.delete(id);
    setLocalLibraryDisplayName(id, "", this.storage);
    try {
      await this.handleStore.remove(id);
    } catch {
      // Ignore persistence errors on unmount.
    }
    this.notify();
  }

  clearOpenedFiles(): void {
    this.openedFiles.clear();
    this.notify();
  }
}

export const localRepositories = new LocalRepositoryManager();

export function canEditLocalSongLibrary(id: string): boolean {
  const backend = localRepositories.get(id);
  return Boolean(
    backend && (backend.access === "write" || backend.kind === "local-files"),
  );
}

export { supportsDirectoryPicker, supportsOpenFilePicker };
