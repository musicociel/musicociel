export type {
  RepositoryAccess,
  RepositoryBackend,
  RepositoryCapabilities,
  RepositoryEntry,
  RepositoryFileChange,
  RepositoryKind,
  RepositoryWriteOptions,
  RepositoryWriteResult,
} from "./types.js";
export {
  RepositoryAccessError,
  RepositoryConflictError,
  toBytes,
  toText,
} from "./types.js";
export {
  disambiguateFileName,
  isIgnoredDirectoryName,
  isIgnoredFileName,
  normalizeRepositoryPath,
} from "./path.js";
export { IndexedDbRepository } from "./indexeddb.js";
export {
  createBrowserRepository,
  defaultOpfsDirectoryProvider,
  isOpfsDisabledByTestHook,
  OpfsRepository,
  resetOpfsSupportCache,
  setOpfsDisabledForTesting,
  supportsOpfs,
  type OpfsDirectoryProvider,
} from "./opfs.js";
export {
  DirectoryHandleStore,
  ensureHandlePermission,
  FileSystemFolderRepository,
  LocalFilesRepository,
  pickLocalDirectory,
  pickLocalFiles,
  SnapshotFolderRepository,
  supportsDirectoryPicker,
  supportsOpenFilePicker,
  type FsDirectoryHandle,
  type FsFileHandle,
  type FsHandleBase,
  type FsPermissionState,
  type FsWritableFileStream,
  type LocalFileRecord,
  type SnapshotFileInput,
} from "./fs-access.js";
export {
  saveFileToDisk,
  supportsSaveFilePicker,
  triggerBrowserDownload,
  type SaveFileOptions,
} from "./download.js";
