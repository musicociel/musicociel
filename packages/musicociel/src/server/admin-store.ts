import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { mergeAdminFile } from "@musicociel/auth/server";
import {
  ConflictError,
  NotFoundError,
  openWorkingCopy,
} from "@musicociel/git-server";

const ADMIN_AUTHOR = {
  name: "Musicociel Admin",
  email: "admin@musicociel.local",
};

// Same shape as in `@musicociel/auth/server`: published typings can't import it.
export interface AdminFileChangeLike {
  path: string;
  content: string | null;
  previous?: string | undefined;
}

export interface AdminFileStoreLike {
  list(prefix: string): Promise<string[]>;
  read(path: string): Promise<string | undefined>;
  commit(changes: AdminFileChangeLike[], message: string): Promise<void>;
}

export interface GitAdminStore extends AdminFileStoreLike {
  readonly dir: string;
  head(): Promise<string>;
  /** Calls `listener` after every commit made through this store. */
  onCommit(listener: () => void): void;
}

/** Whether a library was replaced by another one of the same name. */
function isReplacedLibrary(
  path: string,
  previous: string | undefined,
  current: string | undefined,
): boolean {
  if (!path.startsWith("libraries/") || !previous || !current) return false;
  const [before, after] = [previous, current].map(
    (raw) => JSON.parse(raw) as { createdAt?: string },
  );
  return before!.createdAt !== after!.createdAt;
}

function normalizePrefix(prefix: string): string {
  const cleaned = prefix.replace(/^\/+/u, "").replace(/\/+$/u, "");
  return cleaned ? `${cleaned}/` : "";
}

export async function createGitAdminStore(
  dataDir: string,
): Promise<GitAdminStore> {
  const dir = join(dataDir, "admin");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);

  const workingCopy = await openWorkingCopy(dir, {
    init: true,
    standalone: true,
    initialAuthor: ADMIN_AUTHOR,
  });

  const commitListeners = new Set<() => void>();

  async function readAt(
    path: string,
    commit?: string,
  ): Promise<string | undefined> {
    try {
      return (await workingCopy.readFile(path, commit)).toString("utf8");
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  }

  /** Rebases changes made from an older version of a file onto `head`. */
  async function rebaseChanges(
    changes: AdminFileChangeLike[],
    head: string,
  ): Promise<AdminFileChangeLike[]> {
    const rebased = await Promise.all(
      changes.map(async (change) => {
        if (!("previous" in change)) return change;
        const current = await readAt(change.path, head);
        if (isReplacedLibrary(change.path, change.previous, current))
          throw Object.assign(new Error("The library was replaced"), {
            statusCode: 409,
          });
        const content =
          current === change.previous
            ? change.content
            : (mergeAdminFile(
                change.path,
                change.previous,
                change.content ?? undefined,
                current,
              ) ?? null);
        return content === (current ?? null)
          ? undefined
          : { path: change.path, content };
      }),
    );
    return rebased.filter((change) => change !== undefined);
  }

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

    read: (path) => readAt(path),

    onCommit(listener) {
      commitListeners.add(listener);
    },

    async commit(changes, message) {
      for (;;) {
        const head = await workingCopy.head();
        const rebased = await rebaseChanges(changes, head);
        if (rebased.length === 0) return;
        try {
          await workingCopy.commitChanges(
            rebased,
            { message, author: ADMIN_AUTHOR },
            { baseCommit: head },
          );
          break;
        } catch (error) {
          if (!(error instanceof ConflictError)) throw error;
        }
      }
      for (const listener of commitListeners) listener();
    },
  };
}
