import {
  normalizeRepositoryPath,
  type RepositoryBackend,
} from "@musicociel/repository";
import { songFormat } from "../../core/index.js";
import { libraryBaseUrl } from "./api.js";
import { isLocalLibraryId } from "./local-repositories.js";
import { repositories } from "./repositories.js";
import { uploadLfsBlob } from "./shared-tracks.js";

export const FOLDER_MARKER = ".gitkeep";
/** Largest body the server accepts for a single file write. */
export const MAX_REMOTE_FILE_BYTES = 8 * 1024 * 1024;

const RESERVED_SEGMENTS = new Set(["access", "daw", "edit", "setlist", "song"]);

export interface FolderListing {
  folders: Array<{ name: string; path: string }>;
  files: Array<{ name: string; path: string }>;
}

export function joinPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function parentFolder(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

/** Folder path as a route parameter, keeping sibling routes unambiguous. */
export function folderParam(folder: string): string {
  const first = folder.split("/")[0]!;
  return RESERVED_SEGMENTS.has(first) || first.startsWith("~")
    ? `~${folder}`
    : folder;
}

export function folderFromParam(param: string): string {
  return param.replace(/^~/u, "").replace(/\/+$/u, "");
}

export function isValidEntryName(name: string): boolean {
  const trimmed = name.trim();
  return (
    Boolean(trimmed) &&
    !/[/\\\0]/u.test(trimmed) &&
    ![".", "..", ".git", FOLDER_MARKER].includes(trimmed.toLowerCase())
  );
}

export function fileKind(path: string): "song" | "setlist" | "other" {
  const lower = path.toLowerCase();
  if (lower.endsWith(".musicociel")) return "setlist";
  return songFormat(lower) ? "song" : "other";
}

export function folderListing(
  paths: readonly string[],
  folder: string,
): FolderListing {
  const prefix = folder ? `${folder}/` : "";
  const folders = new Set<string>();
  const files: FolderListing["files"] = [];
  for (const path of paths) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash >= 0) folders.add(rest.slice(0, slash));
    else if (rest !== FOLDER_MARKER) files.push({ name: rest, path });
  }
  const byName = (left: { name: string }, right: { name: string }) =>
    left.name.localeCompare(right.name);
  return {
    folders: [...folders]
      .map((name) => ({ name, path: prefix + name }))
      .sort(byName),
    files: files.sort(byName),
  };
}

/** Files at `path`: the file itself, or everything inside the folder. */
export function filesAt(paths: readonly string[], path: string): string[] {
  return paths.filter(
    (candidate) => candidate === path || candidate.startsWith(`${path}/`),
  );
}

async function backendFor(library: string): Promise<RepositoryBackend> {
  const backend = await repositories.get(library);
  if (!backend) throw new Error(`Library not found: ${library}`);
  return backend;
}

export async function listLibraryPaths(library: string): Promise<string[]> {
  if (!isLocalLibraryId(library)) {
    // The cached copy leaves out LFS files, so prefer the server's manifest.
    try {
      const response = await fetch(
        `${libraryBaseUrl(library)}publication.json`,
      );
      if (response.ok) {
        const { files } = (await response.json()) as {
          files: Array<{ path: string }>;
        };
        return files.map((file) => file.path);
      }
    } catch {
      // Offline: fall back to the cached files.
    }
  }
  const backend = await backendFor(library);
  return (await backend.list()).map((entry) => entry.path);
}

export async function writeLibraryBytes(
  library: string,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const target = normalizeRepositoryPath(path);
  if (!isLocalLibraryId(library) && bytes.length > MAX_REMOTE_FILE_BYTES) {
    await writeLargeRemoteFile(library, target, bytes);
    return;
  }
  const backend = await backendFor(library);
  await backend.write([{ path: target, content: bytes }]);
}

async function commitLargeRemoteFiles(
  library: string,
  files: Array<{ path: string; lfs: { oid: string; size: number } }>,
  lfsPatterns: ReadonlySet<string>,
  baseCommit?: string,
): Promise<string> {
  const response = await fetch(
    `/api/libraries/${encodeURIComponent(library)}/commit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message:
          files.length === 1 ? `Update ${files[0]!.path}` : "Upload files",
        ...(baseCommit ? { baseCommit } : {}),
        files,
        ...(lfsPatterns.size ? { ensureLfsAttributes: [...lfsPatterns] } : {}),
      }),
    },
  );
  if (!response.ok) throw new Error(`Upload failed (HTTP ${response.status})`);
  const result = (await response.json()) as { commit?: string };
  if (!result.commit)
    throw new Error("Upload response does not include a commit");
  return result.commit;
}

async function writeLargeRemoteFile(
  library: string,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const lfs = await uploadLfsBlob(library, new Blob([bytes.slice()]));
  const extension = /\.([a-z0-9]+)$/iu.exec(path)?.[1];
  await commitLargeRemoteFiles(
    library,
    [{ path, lfs }],
    new Set(extension ? [`*.${extension}`] : []),
  );
}

export interface LibraryFileUpload {
  path: string;
  file: globalThis.File;
}

export interface LibraryFilesUploadProgress {
  done: number;
  total: number;
  current: string;
}

const UPLOAD_WRITE_BATCH_BYTES = 448 * 1024;

export async function writeLibraryFiles(
  library: string,
  files: readonly LibraryFileUpload[],
  onProgress?: (progress: LibraryFilesUploadProgress) => void,
): Promise<void> {
  if (!files.length) return;
  const total = files.length;
  let done = 0;
  const progress = (path: string) =>
    onProgress?.({ done, total, current: fileName(path) });
  const normalized = files.map(({ path, file }) => ({
    path: normalizeRepositoryPath(path),
    file,
  }));
  const large = normalized.filter(
    ({ file }) =>
      !isLocalLibraryId(library) && file.size > MAX_REMOTE_FILE_BYTES,
  );
  const largeSet = new Set(large);
  const small = normalized.filter((item) => !largeSet.has(item));
  let head: string | undefined;

  if (large.length) {
    const commitFiles: Array<{
      path: string;
      lfs: { oid: string; size: number };
    }> = [];
    const lfsPatterns = new Set<string>();
    for (const item of large) {
      progress(item.path);
      const lfs = await uploadLfsBlob(library, item.file);
      commitFiles.push({ path: item.path, lfs });
      const extension = /\.([a-z0-9]+)$/iu.exec(item.path)?.[1];
      if (extension) lfsPatterns.add(`*.${extension}`);
      done += 1;
      progress(item.path);
    }
    head = await commitLargeRemoteFiles(
      library,
      commitFiles,
      lfsPatterns,
      head,
    );
  }

  if (small.length) {
    const backend = await backendFor(library);
    let batch: Array<{
      path: string;
      content: Uint8Array;
    }> = [];
    let batchBytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      const result = await backend.write(batch, {
        message:
          batch.length === 1 ? `Update ${batch[0]!.path}` : "Upload files",
        ...(head ? { expectedHead: head } : {}),
      });
      if (result?.head) head = result.head;
      batch = [];
      batchBytes = 0;
    };
    for (const item of small) {
      progress(item.path);
      const bytes = new Uint8Array(await item.file.arrayBuffer());
      batch.push({ path: item.path, content: bytes });
      batchBytes += bytes.length;
      done += 1;
      progress(item.path);
      if (batchBytes >= UPLOAD_WRITE_BATCH_BYTES) await flush();
    }
    await flush();
  }
}

export async function createLibraryFolder(
  library: string,
  folder: string,
): Promise<void> {
  await writeLibraryBytes(
    library,
    joinPath(folder, FOLDER_MARKER),
    new Uint8Array(),
  );
}

export async function deleteLibraryEntry(
  library: string,
  path: string,
): Promise<void> {
  const backend = await backendFor(library);
  for (const file of filesAt(await listLibraryPaths(library), path)) {
    await backend.delete(file);
  }
}

/** Renames a file or a folder; returns false when the target already exists. */
export async function renameLibraryEntry(
  library: string,
  path: string,
  name: string,
): Promise<boolean> {
  const target = joinPath(parentFolder(path), name.trim());
  if (target === path) return true;
  const backend = await backendFor(library);
  const paths = await listLibraryPaths(library);
  if (filesAt(paths, target).length) return false;
  for (const file of filesAt(paths, path)) {
    await writeLibraryBytes(
      library,
      target + file.slice(path.length),
      await backend.read(file),
    );
    await backend.delete(file);
  }
  return true;
}
