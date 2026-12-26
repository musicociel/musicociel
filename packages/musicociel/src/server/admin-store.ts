import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { NotFoundError, openWorkingCopy } from "@musicociel/git-server";

const ADMIN_AUTHOR = {
  name: "Musicociel Admin",
  email: "admin@musicociel.local",
};

export interface AdminFileChangeLike {
  path: string;
  content: string | null;
}

export interface AdminFileStoreLike {
  list(prefix: string): Promise<string[]>;
  read(path: string): Promise<string | undefined>;
  commit(changes: AdminFileChangeLike[], message: string): Promise<void>;
}

export interface GitAdminStore extends AdminFileStoreLike {
  readonly dir: string;
  head(): Promise<string>;
}

function normalizePrefix(prefix: string): string {
  const cleaned = prefix.replace(/^\/+/u, "").replace(/\/+$/u, "");
  return cleaned ? `${cleaned}/` : "";
}

export async function createGitAdminStore(
  dataDir: string,
): Promise<GitAdminStore> {
  const dir = join(dataDir, "_admin");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);

  const workingCopy = await openWorkingCopy(dir, {
    init: true,
    standalone: true,
    initialAuthor: ADMIN_AUTHOR,
  });

  return {
    dir,

    async head() {
      return workingCopy.head();
    },

    async list(prefix) {
      const normalized = normalizePrefix(prefix);
      const files = await workingCopy.listFiles();
      return files
        .map((f) => f.path)
        .filter((p) => !normalized || p.startsWith(normalized))
        .sort();
    },

    async read(path) {
      try {
        const buf = await workingCopy.readFile(path);
        return buf.toString("utf8");
      } catch (error) {
        if (error instanceof NotFoundError) return undefined;
        throw error;
      }
    },

    async commit(changes: AdminFileChangeLike[], message: string) {
      if (changes.length === 0) return;
      await workingCopy.commitChanges(changes, {
        message,
        author: ADMIN_AUTHOR,
      });
    },
  };
}
