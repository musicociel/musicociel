import {
  createBrowserRepository,
  DirectoryHandleStore,
  FileSystemFolderRepository,
  IndexedDbRepository,
  LocalFilesRepository,
  OpfsRepository,
  SnapshotFolderRepository,
  ensureHandlePermission,
  pickLocalDirectory,
  pickLocalFiles,
  supportsDirectoryPicker,
  supportsOpenFilePicker,
  type FsFileHandle,
  type OpfsDirectoryProvider,
  type RepositoryBackend,
  type RepositoryKind,
} from "@musicociel/repository";
import * as m from "./paraglide/messages.js";

export const BROWSER_LOCAL_LIBRARY_ID = "local:library";
export const OPENED_FILES_LIBRARY_ID = "local:files";
export const LOCAL_FOLDER_PREFIX = "local:folder:";

export const LOCAL_FILE_ACCEPT =
  ".cho,.chordpro,.chopro,.crd,.pro,.abc,.nwctxt,.opensong,.xml,.musicociel,.txt";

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

function makeFolderId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${LOCAL_FOLDER_PREFIX}${slug || "folder"}-${suffix}`;
}

export class LocalRepositoryManager {
  private browserLibrary: OpfsRepository | IndexedDbRepository;
  private readonly openedFiles: LocalFilesRepository;
  private readonly folders = new Map<
    string,
    {
      backend: FileSystemFolderRepository | SnapshotFolderRepository;
      permissionNeeded: boolean;
    }
  >();
  private readonly handleStore: DirectoryHandleStore;
  private readonly listeners = new Set<() => void>();
  private readonly browserOptions: {
    dbName?: string;
    preferOpfs?: boolean;
    getDirectory?: OpfsDirectoryProvider;
  };
  private initialized = false;
  private initPromise?: Promise<void>;

  constructor(options?: {
    dbName?: string;
    handleDbName?: string;
    preferOpfs?: boolean;
    getDirectory?: OpfsDirectoryProvider;
  }) {
    this.browserOptions = {
      ...(options?.dbName !== undefined ? { dbName: options.dbName } : {}),
      ...(options?.preferOpfs !== undefined
        ? { preferOpfs: options.preferOpfs }
        : {}),
      ...(options?.getDirectory !== undefined
        ? { getDirectory: options.getDirectory }
        : {}),
    };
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
    try {
      this.browserLibrary = await createBrowserRepository(
        BROWSER_LOCAL_LIBRARY_ID,
        "Local",
        {
          ...(this.browserOptions.dbName !== undefined
            ? { indexedDbName: this.browserOptions.dbName }
            : {}),
          ...(this.browserOptions.preferOpfs !== undefined
            ? { preferOpfs: this.browserOptions.preferOpfs }
            : {}),
          ...(this.browserOptions.getDirectory !== undefined
            ? { getDirectory: this.browserOptions.getDirectory }
            : {}),
        },
      );
    } catch {
      // Keep the default IndexedDB repository fallback.
    }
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

  getBrowserLibrary(): OpfsRepository | IndexedDbRepository {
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
    if (options.browserLibraries) {
      result.push({
        id: this.browserLibrary.id,
        name: options.browserLibraryLabel ?? this.browserLibrary.name,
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
          name: entry.backend.name,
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
          name: options.openedFilesLabel ?? this.openedFiles.name,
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
    const id = makeFolderId(handle.name);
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
    fallbackName = "Folder",
  ): Promise<LocalLibraryDescriptor | undefined> {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return undefined;
    const firstRelative = fileArray[0]?.webkitRelativePath ?? "";
    const rootName = firstRelative.split("/")[0]?.trim() || fallbackName;
    const id = makeFolderId(rootName);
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
