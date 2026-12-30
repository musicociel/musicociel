import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

export interface AdminFileChange {
  path: string;
  content: string | null;
  /**
   * Content this change was based on (`undefined` for a new file). A store that
   * other servers also write to merges the change when the file has moved on.
   */
  previous?: string | undefined;
}

export interface AdminFileStore {
  list(prefix: string): Promise<string[]>;
  read(path: string): Promise<string | undefined>;
  commit(changes: AdminFileChange[], message: string): Promise<void>;
}

function normalizePrefix(prefix: string): string {
  const cleaned = prefix.replace(/^\/+/u, "").replace(/(?<!\/)\/+$/u, "");
  return cleaned ? `${cleaned}/` : "";
}

export function scopeFileId(scope: string): string {
  return createHash("sha256").update(scope).digest("hex").slice(0, 24);
}

async function listFilesRecursive(
  rootDir: string,
  relDir: string,
  out: string[],
): Promise<void> {
  const absDir = relDir ? join(rootDir, relDir) : rootDir;
  let entries;
  try {
    entries = await readdir(absDir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await listFilesRecursive(rootDir, rel, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

export function createDirFileStore(rootDir: string): AdminFileStore {
  return {
    async list(prefix) {
      const normalized = normalizePrefix(prefix);
      const relDir = normalized ? normalized.slice(0, -1) : "";
      const files: string[] = [];
      await listFilesRecursive(rootDir, relDir, files);
      files.sort();
      return files;
    },

    async read(path) {
      try {
        return await readFile(join(rootDir, path), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      }
    },

    async commit(changes) {
      if (changes.length === 0) return;
      for (const change of changes) {
        const filePath = join(rootDir, change.path);
        if (change.content === null) {
          await unlink(filePath).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
        } else {
          await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
          const tmp = `${filePath}.${randomUUID()}.tmp`;
          try {
            await writeFile(tmp, change.content, {
              encoding: "utf8",
              mode: 0o600,
            });
            await rename(tmp, filePath);
          } catch (error) {
            await unlink(tmp).catch(() => undefined);
            throw error;
          }
        }
      }
    },
  };
}

export async function readJsonEntities<T>(
  store: AdminFileStore,
  prefix: string,
): Promise<T[]> {
  const paths = (await store.list(prefix)).filter((p) => p.endsWith(".json"));
  const items: T[] = [];
  for (const path of paths) {
    const raw = await store.read(path);
    if (raw === undefined) continue;
    try {
      items.push(JSON.parse(raw) as T);
    } catch {
      // Ignore corrupt files cleanly.
    }
  }
  return items;
}

export function formatEntityJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function diffEntityChanges<T>(
  prefix: string,
  prev: Map<string, string>,
  nextItems: readonly T[],
  keyOf: (item: T) => string,
  serialize: (item: T) => unknown = (item) => item,
): { changes: AdminFileChange[]; nextMap: Map<string, string> } {
  const dir = normalizePrefix(prefix);
  const nextMap = new Map<string, string>();
  const changes: AdminFileChange[] = [];

  for (const item of nextItems) {
    const path = `${dir}${keyOf(item)}.json`;
    const serialized = formatEntityJson(serialize(item));
    nextMap.set(path, serialized);
    const previous = prev.get(path);
    if (previous !== serialized) {
      changes.push({ path, content: serialized, previous });
    }
  }

  for (const [oldPath, previous] of prev) {
    if (!nextMap.has(oldPath)) {
      changes.push({ path: oldPath, content: null, previous });
    }
  }

  return { changes, nextMap };
}
