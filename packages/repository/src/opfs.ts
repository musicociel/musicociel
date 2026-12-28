import type { FsDirectoryHandle } from "./fs-access.js";
import { IndexedDbRepository } from "./indexeddb.js";
import {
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

export type OpfsDirectoryProvider = () => Promise<FsDirectoryHandle>;

interface GlobalWithStorageTestFlag {
  __MUSICOCIEL_FORCE_INDEXEDDB__?: boolean;
}

let opfsDisabledForTesting = false;
let cachedDefaultOpfsSupport: boolean | undefined;

export function setOpfsDisabledForTesting(disabled: boolean): void {
  opfsDisabledForTesting = disabled;
  cachedDefaultOpfsSupport = undefined;
}

export function resetOpfsSupportCache(): void {
  cachedDefaultOpfsSupport = undefined;
}

export function isOpfsDisabledByTestHook(): boolean {
  return (
    opfsDisabledForTesting ||
    Boolean(
      (globalThis as GlobalWithStorageTestFlag).__MUSICOCIEL_FORCE_INDEXEDDB__,
    )
  );
}

export function defaultOpfsDirectoryProvider():
  OpfsDirectoryProvider | undefined {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.getDirectory !== "function"
  ) {
    return undefined;
  }
  if (typeof window !== "undefined" && window.isSecureContext === false) {
    return undefined;
  }
  return () =>
    navigator.storage.getDirectory() as unknown as Promise<FsDirectoryHandle>;
}

async function probeDirectoryWritable(
  root: FsDirectoryHandle,
): Promise<boolean> {
  const probeDirName = ".musicociel-opfs-probe";
  try {
    const dir = await root.getDirectoryHandle(probeDirName, { create: true });
    const file = await dir.getFileHandle("probe", { create: true });
    const writable = typeof file.createWritable === "function";
    await root.removeEntry(probeDirName, { recursive: true }).catch(() => {});
    return writable;
  } catch {
    await root.removeEntry(probeDirName, { recursive: true }).catch(() => {});
    return false;
  }
}

export async function supportsOpfs(options?: {
  getDirectory?: OpfsDirectoryProvider;
  forceDisabled?: boolean;
}): Promise<boolean> {
  if (options?.forceDisabled || isOpfsDisabledByTestHook()) return false;
  const usingDefault = !options?.getDirectory;
  if (usingDefault && cachedDefaultOpfsSupport !== undefined) {
    return cachedDefaultOpfsSupport;
  }
  const provider = options?.getDirectory ?? defaultOpfsDirectoryProvider();
  if (!provider) {
    if (usingDefault) cachedDefaultOpfsSupport = false;
    return false;
  }
  try {
    const root = await provider();
    const ok = await probeDirectoryWritable(root);
    if (usingDefault) cachedDefaultOpfsSupport = ok;
    return ok;
  } catch {
    if (usingDefault) cachedDefaultOpfsSupport = false;
    return false;
  }
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value).replace(/%/g, "_");
}

async function ensureSubdirectory(
  root: FsDirectoryHandle,
  segments: readonly string[],
  create: boolean,
): Promise<FsDirectoryHandle> {
  let current = root;
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment, { create });
  }
  return current;
}

export class OpfsRepository implements RepositoryBackend {
  readonly kind = "opfs" as const;
  readonly access = "write" as const;
  readonly capabilities: RepositoryCapabilities = {
    write: true,
    delete: true,
    history: false,
    sync: false,
    watch: false,
  };

  private readonly getDirectory: OpfsDirectoryProvider;
  private readonly dirSegments: readonly string[];

  constructor(
    readonly id: string,
    readonly name = id,
    options?: {
      getDirectory?: OpfsDirectoryProvider;
      prefix?: readonly string[];
    },
  ) {
    const provider = options?.getDirectory ?? defaultOpfsDirectoryProvider();
    if (!provider) {
      throw new Error("OPFS is unavailable");
    }
    this.getDirectory = provider;
    this.dirSegments = [
      ...(options?.prefix ?? ["musicociel", "libraries"]),
      encodeSegment(id),
    ];
  }

  private async rootDir(
    create: boolean,
  ): Promise<FsDirectoryHandle | undefined> {
    const root = await this.getDirectory();
    try {
      return await ensureSubdirectory(root, this.dirSegments, create);
    } catch {
      if (!create) return undefined;
      throw new Error(`Could not open OPFS directory for ${this.id}`);
    }
  }

  private async resolveParent(
    base: FsDirectoryHandle,
    rawPath: string,
    create: boolean,
  ): Promise<{ parent: FsDirectoryHandle; fileName: string }> {
    const normalized = normalizeRepositoryPath(rawPath);
    const segments = normalized.split("/");
    const fileName = segments.pop()!;
    const parent = await ensureSubdirectory(base, segments, create);
    return { parent, fileName };
  }

  async list(): Promise<RepositoryEntry[]> {
    const base = await this.rootDir(false);
    if (!base) return [];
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
    await walk(base, "");
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }

  async read(rawPath: string): Promise<Uint8Array> {
    const base = await this.rootDir(false);
    if (!base) throw new Error(`File not found: ${rawPath}`);
    const { parent, fileName } = await this.resolveParent(base, rawPath, false);
    const fileHandle = await parent.getFileHandle(fileName, { create: false });
    const file = await fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async readText(path: string): Promise<string> {
    return toText(await this.read(path));
  }

  async exists(rawPath: string): Promise<boolean> {
    try {
      const base = await this.rootDir(false);
      if (!base) return false;
      const { parent, fileName } = await this.resolveParent(
        base,
        rawPath,
        false,
      );
      await parent.getFileHandle(fileName, { create: false });
      return true;
    } catch {
      return false;
    }
  }

  async write(changes: readonly RepositoryFileChange[]): Promise<void> {
    if (!changes.length) return;
    const base = await this.rootDir(true);
    if (!base) throw new Error(`Could not open OPFS directory for ${this.id}`);
    for (const change of changes) {
      if ("delete" in change) {
        try {
          const { parent, fileName } = await this.resolveParent(
            base,
            change.path,
            false,
          );
          await parent.removeEntry(fileName);
        } catch {
          // Deleting a missing file is a no-op.
        }
      } else {
        const { parent, fileName } = await this.resolveParent(
          base,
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

  async clear(): Promise<void> {
    const root = await this.getDirectory();
    if (this.dirSegments.length === 0) return;
    const parentSegments = this.dirSegments.slice(0, -1);
    const targetName = this.dirSegments[this.dirSegments.length - 1]!;
    try {
      const parent = await ensureSubdirectory(root, parentSegments, false);
      await parent.removeEntry(targetName, { recursive: true });
    } catch {
      // Directory does not exist yet.
    }
  }
}

export async function createBrowserRepository(
  id: string,
  name = id,
  options?: {
    preferOpfs?: boolean;
    getDirectory?: OpfsDirectoryProvider;
    opfsPrefix?: readonly string[];
    indexedDbName?: string;
  },
): Promise<OpfsRepository | IndexedDbRepository> {
  if (
    options?.preferOpfs !== false &&
    (await supportsOpfs(
      options?.getDirectory
        ? { getDirectory: options.getDirectory }
        : undefined,
    ))
  ) {
    return new OpfsRepository(id, name, {
      ...(options?.getDirectory ? { getDirectory: options.getDirectory } : {}),
      ...(options?.opfsPrefix ? { prefix: options.opfsPrefix } : {}),
    });
  }
  return new IndexedDbRepository(id, name, options?.indexedDbName);
}
