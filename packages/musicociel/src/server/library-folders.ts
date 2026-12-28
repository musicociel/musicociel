import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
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

/** Moves the LFS files of a library to its new name, or deletes them. */
export async function moveLfsFolder(
  dataDir: string,
  from: string,
  to?: string,
): Promise<void> {
  const source = join(dataDir, "lfs", from);
  if (!to) return rm(source, { recursive: true, force: true });
  await rename(source, join(dataDir, "lfs", to)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    },
  );
}

/** Moves a library folder to `libraries-removed`. */
export async function archiveLibraryFolder(
  dataDir: string,
  name: string,
): Promise<string> {
  const archiveRoot = join(dataDir, "libraries-removed");
  await mkdir(archiveRoot, { recursive: true });
  const taken = new Set(await readdir(archiveRoot));
  const base = `${name}-${String(Date.now())}`;
  let target = base;
  for (let suffix = 1; taken.has(target); suffix += 1)
    target = `${base}-${String(suffix)}`;
  const path = join(archiveRoot, target);
  await rename(join(dataDir, "libraries", name), path);
  return path;
}

/**
 * Moves folders that hold another library than the one of their name, as when a
 * stop interrupted the moves after a sync. A folder without a marker, or whose
 * name no library uses, is left as it is. LFS files move first, so that the
 * marker still tells what to do if this is interrupted too.
 */
export async function restoreLibraryFolders(
  dataDir: string,
  libraries: readonly { name: string; createdAt: string }[],
  /** Whether the LFS files of that name belong to a `--lib` library. */
  isCliLibrary: (name: string) => boolean = () => false,
): Promise<void> {
  const moveLfs = async (from: string, to?: string) => {
    if (!isCliLibrary(from))
      await moveLfsFolder(
        dataDir,
        from,
        to && !isCliLibrary(to) ? to : undefined,
      );
  };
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
    else if (libraries.some(({ name }) => sameFolder(name, entry.name))) {
      await moveLfs(entry.name);
      await archiveLibraryFolder(dataDir, entry.name);
    }
  }
  for (const { from, to } of renamed) {
    await moveLfs(from, to);
    await rename(join(root, from), join(root, to));
  }
}
