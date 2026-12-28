import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";

const markerPath = (folder: string) =>
  join(folder, ".git", "musicociel-created-at");

/** Some file systems ignore case; two libraries never differ only by it. */
const sameFolder = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

async function readMarker(folder: string): Promise<string | undefined> {
  try {
    return await readFile(markerPath(folder), "utf8");
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code!))
      return undefined;
    throw error;
  }
}

/** Records which library a folder holds: another one can take its name later. */
export async function markLibraryFolder(
  folder: string,
  createdAt: string,
): Promise<void> {
  if ((await readMarker(folder)) === undefined)
    await writeFile(markerPath(folder), createdAt, { mode: 0o600 });
}

async function renameIfPresent(from: string, to: string): Promise<void> {
  await rename(from, to).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function archivePathFor(dataDir: string, name: string): Promise<string> {
  const archiveRoot = join(dataDir, "libraries-removed");
  await mkdir(archiveRoot, { recursive: true });
  const taken = new Set(await readdir(archiveRoot));
  const base = `${name}-${String(Date.now())}`;
  let target = base;
  for (
    let suffix = 1;
    taken.has(target) || taken.has(`${target}.lfs`);
    suffix += 1
  )
    target = `${base}-${String(suffix)}`;
  return join(archiveRoot, target);
}

export interface LibraryFolderOptions {
  /** Whether the LFS files of that name belong to a `--lib` library. */
  isCliLibrary?: (name: string) => boolean;
}

export interface RestoreLibraryFoldersOptions extends LibraryFolderOptions {
  /** Whether a library of that name was removed, for names no library uses. */
  wasRemoved?: (name: string) => Promise<boolean>;
}

/**
 * Moves a library folder to `libraries-removed`, with its LFS files next to it
 * in `<folder>.lfs`.
 */
export async function archiveLibraryFolder(
  dataDir: string,
  name: string,
  { isCliLibrary = () => false }: LibraryFolderOptions = {},
): Promise<void> {
  const folder = join(dataDir, "libraries", name);
  const lfs = join(dataDir, "lfs", name);
  const archive = await archivePathFor(dataDir, name);
  // LFS files first: until the folder moves too, its marker says what to do.
  if (!isCliLibrary(name)) await renameIfPresent(lfs, `${archive}.lfs`);
  try {
    await rename(folder, archive);
  } catch (error) {
    await renameIfPresent(`${archive}.lfs`, lfs);
    throw error;
  }
}

/** Moves a library folder and its LFS files to the new name of the library. */
export async function renameLibraryFolder(
  dataDir: string,
  from: string,
  to: string,
  { isCliLibrary = () => false }: LibraryFolderOptions = {},
): Promise<void> {
  if (!isCliLibrary(from))
    await renameIfPresent(
      join(dataDir, "lfs", from),
      isCliLibrary(to)
        ? `${await archivePathFor(dataDir, from)}.lfs`
        : join(dataDir, "lfs", to),
    );
  await rename(
    join(dataDir, "libraries", from),
    join(dataDir, "libraries", to),
  );
}

/**
 * Moves folders that hold another library than the one of their name, as when a
 * stop interrupted the moves after a removal or a sync. A folder without a
 * marker, or whose name no library is known to have used, is left as it is.
 */
export async function restoreLibraryFolders(
  dataDir: string,
  libraries: readonly { name: string; createdAt: string }[],
  options: RestoreLibraryFoldersOptions = {},
): Promise<void> {
  const root = join(dataDir, "libraries");
  await mkdir(root, { recursive: true });
  // The server refuses libraries outside the data directory: move nothing there.
  if (resolve(await realpath(root)) !== resolve(root)) return;
  const renamed: { from: string; to: string }[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const createdAt = await readMarker(join(root, entry.name));
    if (createdAt === undefined) continue;
    const library = libraries.find((item) => item.createdAt === createdAt);
    if (library?.name === entry.name) continue;
    if (library) renamed.push({ from: entry.name, to: library.name });
    else if (
      libraries.some(({ name }) => sameFolder(name, entry.name)) ||
      (await options.wasRemoved?.(entry.name))
    )
      await archiveLibraryFolder(dataDir, entry.name, options);
  }
  for (const { from, to } of renamed)
    await renameLibraryFolder(dataDir, from, to, options);
}
