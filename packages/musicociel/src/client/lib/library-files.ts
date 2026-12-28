import {
  normalizeRepositoryPath,
  type RepositoryBackend,
} from "@musicociel/repository";
import { authHeaders, libraryBaseUrl } from "./api.js";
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
  return /\.(cho|chordpro|chopro|crd|pro|opensong)$/u.test(lower)
    ? "song"
    : "other";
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

async function writeLargeRemoteFile(
  library: string,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const lfs = await uploadLfsBlob(library, new Blob([bytes.slice()]));
  const extension = /\.([a-z0-9]+)$/iu.exec(path)?.[1];
  const response = await fetch(
    `/api/libraries/${encodeURIComponent(library)}/commit`,
    {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        message: `Update ${path}`,
        files: [{ path, lfs }],
        ...(extension ? { ensureLfsAttributes: [`*.${extension}`] } : {}),
      }),
    },
  );
  if (!response.ok) throw new Error(`Upload failed (HTTP ${response.status})`);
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
