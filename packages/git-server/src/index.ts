import { createHash, randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";

const exec = promisify(execFile);
const gitEnv = {
  ...process.env,
  GIT_LITERAL_PATHSPECS: "1",
  GIT_TERMINAL_PROMPT: "0",
};
const locks = new Map<string, Promise<void>>();
export const gitObjectIdPattern = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export function isGitObjectId(value: string): boolean {
  return gitObjectIdPattern.test(value);
}

export interface GitFile {
  path: string;
  size: number;
  sha256: string;
}

export interface FileChange {
  path: string;
  content: Uint8Array | string | null;
}

export class ConflictError extends Error {
  constructor(readonly head: string) {
    super("One or more changed paths have changed since the base commit");
    this.name = "ConflictError";
  }
}

export class DirtyError extends Error {
  constructor() {
    super(
      "The working tree has uncommitted changes on one or more requested paths",
    );
    this.name = "DirtyError";
  }
}

export class IgnoredPathError extends Error {
  constructor() {
    super("The requested path is ignored by Git");
    this.name = "IgnoredPathError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "Repository object not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class IsDirectoryError extends Error {
  constructor(message = "The requested path is a directory") {
    super(message);
    this.name = "IsDirectoryError";
  }
}

export class ProtectedPathError extends Error {
  constructor() {
    super("The requested path is inside Git's hooks directory");
    this.name = "ProtectedPathError";
  }
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr = "",
  ) {
    super(message);
    this.name = "GitError";
  }
}

async function run(
  dir: string,
  args: string[],
  options: {
    allowFailure?: boolean;
    encoding?: BufferEncoding | null;
  } = {},
): Promise<string | Buffer> {
  try {
    const result = await exec("git", args, {
      cwd: dir,
      env: gitEnv,
      encoding: options.encoding === undefined ? "utf8" : options.encoding,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    return result.stdout;
  } catch (error) {
    const e = error as NodeJS.ErrnoException & {
      stderr?: string;
      code?: number;
    };
    if (options.allowFailure) return "";
    throw new GitError(e.message, e.stderr ?? "");
  }
}

async function catFileBatch(dir: string, objectIds: string[]): Promise<Buffer> {
  return new Promise((resolveBatch, rejectBatch) => {
    const child = spawn("git", ["cat-file", "--batch"], {
      cwd: dir,
      env: gitEnv,
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(Buffer.from(chunk)));
    child.stdin.on("error", (cause) => {
      rejectBatch(
        new GitError(cause.message, Buffer.concat(stderr).toString()),
      );
    });
    child.on("error", (cause) => {
      rejectBatch(
        new GitError(cause.message, Buffer.concat(stderr).toString()),
      );
    });
    child.on("close", (code) => {
      if (code !== 0) {
        rejectBatch(
          new GitError(
            `git cat-file --batch exited with status ${code}`,
            Buffer.concat(stderr).toString(),
          ),
        );
        return;
      }
      resolveBatch(Buffer.concat(stdout));
    });
    child.stdin.end(`${objectIds.join("\n")}\n`);
  });
}

async function readBlob(dir: string, objectId: string): Promise<Buffer> {
  return new Promise((resolveBlob, rejectBlob) => {
    const child = spawn("git", ["cat-file", "blob", objectId], {
      cwd: dir,
      env: gitEnv,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(Buffer.from(chunk)));
    child.on("error", (cause) => {
      rejectBlob(new GitError(cause.message, Buffer.concat(stderr).toString()));
    });
    child.on("close", (code) => {
      if (code !== 0) {
        rejectBlob(
          new GitError(
            `git cat-file blob exited with status ${code}`,
            Buffer.concat(stderr).toString(),
          ),
        );
        return;
      }
      resolveBlob(Buffer.concat(stdout));
    });
  });
}

function safePath(path: string): string {
  if (
    !path ||
    path.includes("\0") ||
    isAbsolute(path) ||
    /^[a-zA-Z]:(?:$|[\\/])/.test(path) ||
    path.includes("\\")
  )
    throw new Error("Invalid repository path");
  const parts = path.split("/");
  if (
    parts.some(
      (part) =>
        !part || part === "." || part === ".." || part.toLowerCase() === ".git",
    )
  )
    throw new Error("Unsafe repository path");
  return path;
}

function literalPath(path: string): string {
  return safePath(path);
}

async function realPathOrResolved(path: string): Promise<string> {
  const missing: string[] = [];
  let current = resolve(path);
  while (true) {
    try {
      return resolve(await realpath(current), ...missing.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.push(basename(current));
      current = parent;
    }
  }
}

function isWithinPath(root: string, path: string): boolean {
  const relativePath = relative(root, path);
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

async function isWorkingCopy(dir: string): Promise<boolean> {
  return (
    (
      await run(dir, ["rev-parse", "--is-inside-work-tree"], {
        allowFailure: true,
      })
    )
      .toString()
      .trim() === "true"
  );
}

async function commandSuccess(dir: string, args: string[]): Promise<boolean> {
  try {
    await exec("git", args, {
      cwd: dir,
      env: gitEnv,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return true;
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { code?: number };
    if (e.code === 1) return false;
    throw new GitError(e.message, (error as { stderr?: string }).stderr ?? "");
  }
}

async function isIgnoredPath(dir: string, path: string): Promise<boolean> {
  const env: NodeJS.ProcessEnv = { ...gitEnv };
  delete env.GIT_LITERAL_PATHSPECS;
  return new Promise((resolveIgnored, rejectIgnored) => {
    const child = spawn("git", ["check-ignore", "--quiet", "--stdin", "-z"], {
      cwd: dir,
      env,
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    });
    const stderr: Buffer[] = [];
    child.stderr.on("data", (chunk: Buffer) => stderr.push(Buffer.from(chunk)));
    const reject = (cause: Error) =>
      rejectIgnored(
        new GitError(cause.message, Buffer.concat(stderr).toString()),
      );
    child.stdin.on("error", reject);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolveIgnored(true);
      else if (code === 1) resolveIgnored(false);
      else
        rejectIgnored(
          new GitError(
            `git check-ignore --stdin -z exited with status ${code}`,
            Buffer.concat(stderr).toString(),
          ),
        );
    });
    child.stdin.end(`./${path}\0`);
  });
}

async function commitExists(dir: string, commit: string): Promise<boolean> {
  try {
    await exec("git", ["cat-file", "-e", `${commit}^{commit}`], {
      cwd: dir,
      env: gitEnv,
      windowsHide: true,
    });
    return true;
  } catch (error) {
    const cause = error as NodeJS.ErrnoException & { stderr?: string };
    if (typeof cause.code === "number") return false;
    throw new GitError(cause.message, cause.stderr ?? "");
  }
}

function parseCatFileBatch(
  data: Buffer,
  objectIds: string[],
): Map<string, Buffer> {
  const contents = new Map<string, Buffer>();
  let offset = 0;
  for (const objectId of objectIds) {
    const headerEnd = data.indexOf(0x0a, offset);
    if (headerEnd < 0) throw new GitError("Incomplete git cat-file batch");
    const [returnedId, type, sizeText] = data
      .toString("ascii", offset, headerEnd)
      .split(" ");
    if (returnedId !== objectId)
      throw new GitError("Unexpected object in git cat-file batch");
    if (type !== "blob" || !sizeText)
      throw new NotFoundError(`Blob not found: ${objectId}`);
    const size = Number(sizeText);
    const start = headerEnd + 1;
    const end = start + size;
    if (!Number.isSafeInteger(size) || size < 0 || data[end] !== 0x0a)
      throw new GitError("Invalid git cat-file batch response");
    contents.set(objectId, Buffer.from(data.subarray(start, end)));
    offset = end + 1;
  }
  return contents;
}

export interface WorkingCopy {
  readonly dir: string;
  head(): Promise<string>;
  listFiles(commit?: string): Promise<GitFile[]>;
  readFile(path: string, commit?: string): Promise<Buffer>;
  commitChanges(
    changes: FileChange[],
    options: { message: string; author: { name: string; email: string } },
    commitOptions?: {
      baseCommit?: string;
      beforeCommit?: () => void | Promise<void>;
    },
  ): Promise<string>;
  watch(onChange: (head: string) => void): Promise<() => void>;
}

function stripTrailingNewline(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  return value.endsWith("\n") ? value.slice(0, -1) : value;
}

export async function openWorkingCopy(
  dir: string,
  options: {
    init?: boolean;
    initialAuthor?: { name: string; email: string };
    standalone?: boolean;
  } = {},
): Promise<WorkingCopy> {
  const absolute = resolve(dir);
  await mkdir(absolute, { recursive: true });
  if (options.standalone && options.init) {
    try {
      await lstat(join(absolute, ".git"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await run(absolute, ["init", "-b", "main"]);
    }
  }
  if (!(await isWorkingCopy(absolute))) {
    if (!options.init)
      throw new GitError(`${absolute} is not a git working copy`);
    await run(absolute, ["init", "-b", "main"]);
  }
  const root = stripTrailingNewline(
    (await run(absolute, ["rev-parse", "--show-toplevel"])).toString(),
  );
  const repoDir = resolve(root);
  const realRepoDir = await realPathOrResolved(repoDir);
  if (
    options.standalone &&
    realRepoDir !== (await realPathOrResolved(absolute))
  )
    throw new GitError(`${absolute} is not a standalone git working copy`);
  const rawPrefix = stripTrailingNewline(
    (await run(absolute, ["rev-parse", "--show-prefix"])).toString(),
  );
  const prefixPath = rawPrefix.replace(/\/+$/, "");
  const prefix = prefixPath ? `${safePath(prefixPath)}/` : "";
  const initialPathspec = prefixPath ? literalPath(prefixPath) : ".";
  const initialAuthor = options.initialAuthor ?? {
    name: "Musicociel",
    email: "musicociel@localhost",
  };
  const hasHead = (
    await run(absolute, ["rev-parse", "--verify", "HEAD"], {
      allowFailure: true,
    })
  )
    .toString()
    .trim();
  if (!hasHead) {
    if (!options.init)
      throw new GitError(
        `${absolute} has no commits; open with init: true to create the initial commit`,
      );
    await run(repoDir, [
      "-c",
      `user.name=${initialAuthor.name}`,
      "-c",
      `user.email=${initialAuthor.email}`,
      "add",
      "-A",
      "--",
      initialPathspec,
    ]);
    if (
      (await run(repoDir, ["status", "--porcelain", "--", initialPathspec]))
        .toString()
        .trim()
    ) {
      await run(repoDir, [
        "-c",
        `user.name=${initialAuthor.name}`,
        "-c",
        `user.email=${initialAuthor.email}`,
        "commit",
        "-m",
        "Initial commit",
        "--",
        initialPathspec,
      ]);
    } else {
      const staged = (
        (await run(repoDir, [
          "diff",
          "--cached",
          "--name-only",
          "-z",
        ])) as string
      )
        .split("\0")
        .filter(Boolean);
      if (prefix && staged.some((path) => !path.startsWith(prefix)))
        throw new GitError(
          "Cannot initialize a library while other repository paths are staged",
        );
      await run(repoDir, [
        "-c",
        `user.name=${initialAuthor.name}`,
        "-c",
        `user.email=${initialAuthor.email}`,
        "commit",
        "--allow-empty",
        "-m",
        "Initial commit",
      ]);
    }
  }
  await run(absolute, ["config", "receive.denyCurrentBranch", "updateInstead"]);
  const shaCache = new Map<string, string>();
  const listingsInFlight = new Map<string, Promise<GitFile[]>>();

  async function readTree(path: string, commit?: string): Promise<Buffer> {
    const target = `${prefix}${safePath(path)}`;
    const ref = commit ?? "HEAD";
    if (ref !== "HEAD" && !isGitObjectId(ref))
      throw new Error("Invalid commit reference");
    if (ref !== "HEAD" && !(await commitExists(repoDir, ref)))
      throw new NotFoundError(`Commit not found: ${ref}`);
    const entries = (
      await run(repoDir, [
        "ls-tree",
        "-r",
        "-z",
        "--full-tree",
        ref,
        "--",
        literalPath(target),
      ])
    )
      .toString()
      .split("\0")
      .filter(Boolean);
    const item = entries.find(
      (entry) => entry.slice(entry.indexOf("\t") + 1) === target,
    );
    if (!item) throw new NotFoundError(`File not found: ${target}`);
    const oid = item.slice(0, item.indexOf("\t")).split(/\s+/)[2];
    if (!oid) throw new Error(`File not found: ${target}`);
    return readBlob(repoDir, oid);
  }

  async function treeHasPath(path: string, commit: string): Promise<boolean> {
    const target = `${prefix}${safePath(path)}`;
    const entries = (
      await run(repoDir, [
        "ls-tree",
        "-r",
        "-z",
        "--name-only",
        "--full-tree",
        commit,
        "--",
        literalPath(target),
      ])
    )
      .toString()
      .split("\0");
    return entries.includes(target);
  }

  async function treeHasDirectory(
    path: string,
    commit: string,
  ): Promise<boolean> {
    const target = `${prefix}${safePath(path)}`;
    const entries = (
      await run(repoDir, [
        "ls-tree",
        "-d",
        "-z",
        "--full-tree",
        commit,
        "--",
        literalPath(target),
      ])
    )
      .toString()
      .split("\0")
      .filter(Boolean);
    return entries.some(
      (entry) => entry.slice(entry.indexOf("\t") + 1) === target,
    );
  }

  return {
    dir: absolute,
    async head() {
      return (await run(repoDir, ["rev-parse", "HEAD"])).toString().trim();
    },
    listFiles(commit = "HEAD") {
      if (commit !== "HEAD" && !isGitObjectId(commit))
        return Promise.reject(new Error("Invalid commit reference"));
      const inFlight = listingsInFlight.get(commit);
      if (inFlight) return inFlight;
      const listing = (async () => {
        const raw = (await run(
          repoDir,
          ["ls-tree", "-r", "-z", "--long", "--full-tree", commit],
          { encoding: null },
        )) as Buffer;
        const decoder = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        });
        const entries: Array<{
          mode: string;
          type: string;
          oid: string;
          size: number;
          path: string;
        }> = [];
        let start = 0;
        while (start < raw.length) {
          const end = raw.indexOf(0, start);
          if (end < 0) break;
          const entry = raw.subarray(start, end);
          start = end + 1;
          const tab = entry.indexOf(0x09);
          if (tab < 0) continue;
          const [mode, type, oid, sizeText] = entry
            .subarray(0, tab)
            .toString("ascii")
            .trim()
            .split(/\s+/);
          let path: string;
          try {
            path = decoder.decode(entry.subarray(tab + 1));
          } catch {
            continue;
          }
          const size = Number(sizeText);
          try {
            safePath(path.slice(prefix.length));
          } catch {
            continue;
          }
          if (
            type !== "blob" ||
            mode === "120000" ||
            !oid ||
            !path.startsWith(prefix) ||
            !Number.isSafeInteger(size) ||
            size < 0
          )
            continue;
          entries.push({ mode: mode ?? "", type, oid, size, path });
        }
        const uncached = [
          ...new Set(
            entries.map(({ oid }) => oid).filter((oid) => !shaCache.has(oid)),
          ),
        ];
        if (uncached.length) {
          const batch = await catFileBatch(repoDir, uncached);
          for (const [oid, content] of parseCatFileBatch(batch, uncached))
            shaCache.set(
              oid,
              createHash("sha256").update(content).digest("hex"),
            );
        }
        return entries.map(({ path, oid, size }) => ({
          path: path.slice(prefix.length),
          size,
          sha256: shaCache.get(oid)!,
        }));
      })().finally(() => {
        if (listingsInFlight.get(commit) === listing)
          listingsInFlight.delete(commit);
      });
      listingsInFlight.set(commit, listing);
      return listing;
    },
    readFile: readTree,
    async commitChanges(
      changes,
      commitOptions,
      { baseCommit, beforeCommit } = {},
    ) {
      if (!changes.length)
        return (await run(repoDir, ["rev-parse", "HEAD"])).toString().trim();
      if (baseCommit && !isGitObjectId(baseCommit))
        throw new Error("Invalid base commit");
      if (baseCommit && !(await commitExists(repoDir, baseCommit)))
        throw new NotFoundError(`Commit not found: ${baseCommit}`);
      const normalized = changes.map(({ path, content }) => ({
        path: safePath(path),
        content,
      }));
      return withLock(repoDir, async () => {
        const head = (await run(repoDir, ["rev-parse", "HEAD"]))
          .toString()
          .trim();
        const hookPath = stripTrailingNewline(
          (await run(repoDir, ["rev-parse", "--git-path", "hooks"])).toString(),
        );
        const realHooksDir = await realPathOrResolved(
          resolve(repoDir, hookPath),
        );
        const hooksDirInsideRepo = isWithinPath(realRepoDir, realHooksDir);
        for (const item of normalized) {
          const repoPath = `${prefix}${item.path}`;
          const pathspec = literalPath(repoPath);
          const diskPath = resolve(repoDir, repoPath);
          const relPath = relative(repoDir, diskPath);
          if (
            relPath.startsWith(`..${sep}`) ||
            relPath === ".." ||
            isAbsolute(relPath)
          )
            throw new Error("Path escapes the repository");
          await assertNoSymlink(repoDir, diskPath);
          if (
            hooksDirInsideRepo &&
            isWithinPath(realHooksDir, await realPathOrResolved(diskPath))
          )
            throw new ProtectedPathError();
          if (await treeHasDirectory(item.path, head))
            throw new IsDirectoryError(`Path is a directory: ${repoPath}`);
          try {
            if ((await lstat(diskPath)).isDirectory())
              throw new IsDirectoryError(`Path is a directory: ${repoPath}`);
          } catch (error) {
            if (error instanceof IsDirectoryError) throw error;
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
          }
          if (
            baseCommit &&
            !(await commandSuccess(repoDir, [
              "diff",
              "--quiet",
              baseCommit,
              head,
              "--",
              pathspec,
            ]))
          )
            throw new ConflictError(head);
          if (item.content === null && !(await treeHasPath(item.path, head))) {
            try {
              await lstat(diskPath);
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (code === "ENOENT" || code === "ENOTDIR")
                throw new NotFoundError(`File not found: ${repoPath}`);
              throw error;
            }
          }
          if (await isIgnoredPath(repoDir, repoPath))
            throw new IgnoredPathError();
          const dirty = (
            await run(repoDir, [
              "status",
              "--porcelain",
              "--ignored=matching",
              "--untracked-files=all",
              "--",
              pathspec,
            ])
          ).toString();
          const statusLines = dirty.trim().split(/\r?\n/);
          if (statusLines.some((line) => line.startsWith("!!")))
            throw new IgnoredPathError();
          if (dirty.trim()) throw new DirtyError();
        }
        await beforeCommit?.();
        const trackedPaths = new Set<string>();
        for (const item of normalized) {
          const repoPath = `${prefix}${item.path}`;
          if (await treeHasPath(item.path, head)) trackedPaths.add(repoPath);
        }
        const indexedPaths = new Set<string>();
        const createdFiles = new Set<string>();
        try {
          for (const item of normalized) {
            const repoPath = `${prefix}${item.path}`;
            const diskPath = resolve(repoDir, repoPath);
            const pathspec = literalPath(repoPath);
            if (item.content === null) {
              await unlink(diskPath);
            } else {
              await mkdir(dirname(diskPath), { recursive: true });
              let originalMode: number | undefined;
              try {
                originalMode = (await lstat(diskPath)).mode & 0o7777;
              } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
              }
              const temporaryPath = join(
                dirname(diskPath),
                `.musicociel-${randomBytes(12).toString("hex")}.tmp`,
              );
              let temporaryCreated = false;
              try {
                const file = await open(
                  temporaryPath,
                  "wx",
                  originalMode ?? 0o666,
                );
                temporaryCreated = true;
                try {
                  await file.writeFile(item.content);
                } finally {
                  await file.close();
                }
                if (originalMode !== undefined)
                  await chmod(temporaryPath, originalMode);
                await rename(temporaryPath, diskPath);
                if (!trackedPaths.has(repoPath)) createdFiles.add(repoPath);
              } finally {
                if (temporaryCreated)
                  await unlink(temporaryPath).catch(() => undefined);
              }
            }
            indexedPaths.add(repoPath);
            await run(repoDir, ["add", "-A", "--", pathspec]);
          }
          const stagedChanges = await commandSuccess(repoDir, [
            "diff",
            "--cached",
            "--quiet",
            head,
            "--",
            ...normalized.map(({ path }) => literalPath(`${prefix}${path}`)),
          ]);
          if (stagedChanges) return head;
          const author = `${commitOptions.author.name} <${commitOptions.author.email}>`;
          await run(repoDir, [
            "-c",
            `user.name=${commitOptions.author.name}`,
            "-c",
            `user.email=${commitOptions.author.email}`,
            "commit",
            "-m",
            commitOptions.message,
            `--author=${author}`,
            "--",
            ...normalized.map(({ path }) => literalPath(`${prefix}${path}`)),
          ]);
          return (await run(repoDir, ["rev-parse", "HEAD"])).toString().trim();
        } catch (error) {
          for (const repoPath of new Set([...trackedPaths, ...indexedPaths])) {
            await run(repoDir, [
              "reset",
              "-q",
              "HEAD",
              "--",
              literalPath(repoPath),
            ]).catch(() => undefined);
          }
          if (trackedPaths.size) {
            await run(repoDir, [
              "checkout",
              "HEAD",
              "--",
              ...[...trackedPaths].map(literalPath),
            ]).catch(() => undefined);
          }
          for (const repoPath of createdFiles)
            await unlink(resolve(repoDir, repoPath)).catch(() => undefined);
          throw error;
        }
      });
    },
    async watch(onChange) {
      let previous = (await run(repoDir, ["rev-parse", "HEAD"]))
        .toString()
        .trim();
      let running = false;
      const timer = setInterval(() => {
        if (running) return;
        running = true;
        void (async () => {
          try {
            const current = (await run(repoDir, ["rev-parse", "HEAD"]))
              .toString()
              .trim();
            if (previous !== current) onChange(current);
            previous = current;
          } catch {
            return;
          } finally {
            running = false;
          }
        })();
      }, 2000);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}

async function withLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  locks.set(key, current);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (locks.get(key) === current) locks.delete(key);
  }
}

async function assertNoSymlink(root: string, target: string): Promise<void> {
  let current = root;
  for (const part of relative(root, target).split(sep)) {
    if (!part || part === ".") continue;
    current = resolve(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error(
          "Symbolic links are not allowed in repository write paths",
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export type ReadApiRoute = "publication" | "files" | "at";
export type ReadApiAuthorizer = (
  req: IncomingMessage,
  libraryName: string,
  route: ReadApiRoute,
  path?: string,
  commit?: string,
) => boolean | Promise<boolean>;

export function createReadApi(
  libraries: Map<string, WorkingCopy>,
  authorize?: ReadApiAuthorizer,
) {
  return async function handleReadApi(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const rawSegments = (req.url ?? "/").split("?", 1)[0]!.split("/");
    if (
      req.method === "GET" &&
      rawSegments[1] === "api" &&
      rawSegments[2] === "libraries"
    ) {
      let route: string;
      try {
        route = decodeURIComponent(rawSegments[4] ?? "");
      } catch {
        res.writeHead(400).end();
        return true;
      }
      if (route === "files" || route === "at") {
        const encodedPath = rawSegments.slice(route === "files" ? 5 : 6);
        try {
          if (!encodedPath.length || encodedPath.some((segment) => !segment))
            throw new Error("Invalid repository path");
          const path = encodedPath
            .map(decodeURIComponent)
            .join("/")
            .replaceAll("\\", "/");
          if (
            path
              .split("/")
              .some(
                (part) =>
                  !part ||
                  part === "." ||
                  part === ".." ||
                  part.toLowerCase() === ".git",
              )
          )
            throw new Error("Invalid repository path");
        } catch {
          res.writeHead(400).end();
          return true;
        }
      }
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "api" || parts[1] !== "libraries" || parts.length < 4)
      return false;
    let name: string;
    try {
      name = decodeURIComponent(parts[2]!);
    } catch {
      res.writeHead(400).end();
      return true;
    }
    const library = libraries.get(name);
    if (!library) {
      res.writeHead(404).end();
      return true;
    }
    if (
      parts[3] === "publication.json" &&
      parts.length === 4 &&
      req.method === "GET"
    ) {
      if (authorize && !(await authorize(req, name, "publication"))) {
        res.writeHead(404).end();
        return true;
      }
      const commit = await library.head();
      const etag = `"${commit}"`;
      if (req.headers["if-none-match"] === etag) {
        res
          .writeHead(304, {
            ETag: etag,
            "Cache-Control": "no-cache",
          })
          .end();
        return true;
      }
      const files = await library.listFiles(commit);
      res.writeHead(200, {
        "Content-Type": "application/json",
        ETag: etag,
        "Cache-Control": "no-cache",
      });
      res.end(
        JSON.stringify({
          format: 1,
          version: commit,
          generated: new Date().toISOString(),
          base: `at/${commit}/`,
          files,
        }),
      );
      return true;
    }
    const isCurrentPath = parts[3] === "files" && req.method === "GET";
    const isPinnedPath = parts[3] === "at" && req.method === "GET";
    if (isCurrentPath || isPinnedPath) {
      const rawSegments = url.pathname.split("/");
      const encodedPath = rawSegments.slice(isPinnedPath ? 6 : 5).join("/");
      let path: string;
      try {
        if (!encodedPath || encodedPath.split("/").some((segment) => !segment))
          throw new Error("Invalid repository path");
        const decoded = decodeURIComponent(encodedPath);
        if (decoded.includes("\\")) throw new Error("Invalid repository path");
        path = safePath(decoded);
      } catch {
        res.writeHead(400).end();
        return true;
      }
      if (isCurrentPath && url.searchParams.has("commit")) {
        res.writeHead(400).end();
        return true;
      }
      const commit = isPinnedPath ? parts[4] : undefined;
      if (isPinnedPath && (!commit || !isGitObjectId(commit))) {
        res.writeHead(400).end();
        return true;
      }
      if (
        authorize &&
        !(await authorize(
          req,
          name,
          isPinnedPath ? "at" : "files",
          path,
          commit,
        ))
      ) {
        res.writeHead(404).end();
        return true;
      }
      const version = commit ?? (await library.head());
      let bytes: Buffer;
      try {
        bytes = await library.readFile(path, version);
      } catch (error) {
        if (error instanceof NotFoundError) {
          res.writeHead(404).end();
          return true;
        }
        if (
          error instanceof Error &&
          error.message === "Invalid commit reference"
        ) {
          res.writeHead(400).end();
          return true;
        }
        throw error;
      }
      const etag = `"${version}"`;
      const cacheControl = isPinnedPath
        ? `${authorize ? "private" : "public"}, max-age=31536000, immutable`
        : "no-cache";
      if (req.headers["if-none-match"] === etag) {
        res
          .writeHead(304, {
            ETag: etag,
            "Cache-Control": cacheControl,
            "X-Content-Type-Options": "nosniff",
          })
          .end();
        return true;
      }
      res.writeHead(200, {
        "Content-Type": contentType(path),
        ETag: etag,
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
      });
      res.end(bytes);
      return true;
    }
    return false;
  };
}

function contentType(path: string): string {
  const ext = extname(path).toLowerCase();
  return (
    (
      {
        ".json": "application/json",
        ".yaml": "text/yaml; charset=utf-8",
        ".yml": "text/yaml; charset=utf-8",
        ".cho": "text/plain; charset=utf-8",
        ".chopro": "text/plain; charset=utf-8",
        ".chordpro": "text/plain; charset=utf-8",
        ".pro": "text/plain; charset=utf-8",
        ".crd": "text/plain; charset=utf-8",
        ".opensong": "text/plain; charset=utf-8",
        ".xml": "text/plain; charset=utf-8",
      } as Record<string, string>
    )[ext] ?? (ext ? "application/octet-stream" : "text/plain; charset=utf-8")
  );
}

export interface SmartHttpOptions {
  subPath: string;
  allowPush: boolean;
  onPushComplete?: () => void | Promise<void>;
}

function pktLine(line: string): string {
  return `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;
}

export async function handleSmartHttp(
  repoDir: string,
  req: IncomingMessage,
  res: ServerResponse,
  options: SmartHttpOptions,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const subPath = options.subPath.replace(/^\/+/u, "");
  const realDir = await realPathOrResolved(resolve(repoDir));

  if (req.method === "GET" && subPath === "info/refs") {
    const service = url.searchParams.get("service");
    if (service !== "git-upload-pack" && service !== "git-receive-pack") {
      res.writeHead(400).end("Unsupported git service");
      return true;
    }
    if (service === "git-receive-pack" && !options.allowPush) {
      res.writeHead(403).end("Push is disabled for this repository");
      return true;
    }
    const subcommand = service.slice(4);
    const output = (await run(
      realDir,
      [subcommand, "--stateless-rpc", "--advertise-refs", realDir],
      { encoding: null },
    )) as Buffer;
    res.writeHead(200, {
      "Content-Type": `application/x-${service}-advertisement`,
      "Cache-Control": "no-cache",
    });
    res.write(`${pktLine(`# service=${service}\n`)}0000`);
    res.end(output);
    return true;
  }

  if (
    req.method === "POST" &&
    (subPath === "git-upload-pack" || subPath === "git-receive-pack")
  ) {
    const service = subPath;
    if (service === "git-receive-pack" && !options.allowPush) {
      res.writeHead(403).end("Push is disabled for this repository");
      return true;
    }
    const subcommand = service.slice(4);
    const executeRpc = async (): Promise<void> => {
      if (service === "git-receive-pack") {
        await run(realDir, [
          "config",
          "receive.denyCurrentBranch",
          "updateInstead",
        ]);
      }
      await new Promise<void>((resolveRpc, rejectRpc) => {
        const args =
          service === "git-receive-pack"
            ? [
                "-c",
                "receive.denyNonFastForwards=true",
                "-c",
                "receive.denyDeletes=true",
                subcommand,
                "--stateless-rpc",
                realDir,
              ]
            : [subcommand, "--stateless-rpc", realDir];
        const child = spawn("git", args, {
          cwd: realDir,
          env: gitEnv,
          windowsHide: true,
        });
        const stderrChunks: Buffer[] = [];
        child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
        child.on("error", rejectRpc);

        res.writeHead(200, {
          "Content-Type": `application/x-${service}-result`,
          "Cache-Control": "no-cache",
        });
        child.stdout.pipe(res);

        child.stdin.on("error", () => undefined);
        const encoding = (req.headers["content-encoding"] ?? "").toLowerCase();
        if (encoding === "gzip") {
          const gunzip = createGunzip();
          gunzip.on("error", (err) => {
            child.kill();
            rejectRpc(err);
          });
          req.pipe(gunzip).pipe(child.stdin);
        } else {
          req.pipe(child.stdin);
        }

        child.on("close", (code) => {
          if (code === 0) resolveRpc();
          else {
            const msg = Buffer.concat(stderrChunks).toString("utf8").trim();
            rejectRpc(new GitError(msg || `git ${subcommand} failed`, msg));
          }
        });
      });
    };

    if (service === "git-receive-pack") {
      await withLock(realDir, executeRpc);
      await options.onPushComplete?.();
    } else {
      await executeRpc();
    }
    return true;
  }

  return false;
}

function remoteGitEnv(authHeader?: string): NodeJS.ProcessEnv {
  if (!authHeader) return gitEnv;
  return {
    ...gitEnv,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: authHeader,
  };
}

export async function cloneRepoFromRemote(
  targetDir: string,
  options: { remoteUrl: string; authHeader?: string },
): Promise<void> {
  const abs = resolve(targetDir);
  await mkdir(dirname(abs), { recursive: true });
  await exec(
    "git",
    ["clone", "--branch", "main", "--single-branch", options.remoteUrl, abs],
    {
      env: remoteGitEnv(options.authHeader),
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    },
  );
  await run(abs, ["config", "receive.denyCurrentBranch", "updateInstead"]);
}

export type PeerRepoSyncResult =
  | { status: "up-to-date"; head: string }
  | { status: "updated"; head: string }
  | { status: "pushed"; head: string }
  | { status: "merged"; head: string }
  | { status: "conflict"; head: string; conflictBranch: string };

export async function syncRepoWithRemote(
  repoDir: string,
  options: {
    remoteUrl: string;
    authHeader?: string;
    mode: "read-only" | "bidirectional";
    peerId: string;
    author?: { name: string; email: string };
  },
): Promise<PeerRepoSyncResult> {
  const realDir = await realPathOrResolved(resolve(repoDir));
  const authEnv = remoteGitEnv(options.authHeader);
  const runRemote = (args: string[]) =>
    exec("git", args, {
      cwd: realDir,
      env: authEnv,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
  const author = options.author ?? {
    name: "Musicociel Peer Sync",
    email: "sync@musicociel.local",
  };
  const remoteRef = "refs/remotes/peer/main";

  return withLock(realDir, async () => {
    await runRemote([
      "fetch",
      "--no-tags",
      options.remoteUrl,
      `+refs/heads/main:${remoteRef}`,
    ]);

    const localHead = stripTrailingNewline(
      (await run(realDir, ["rev-parse", "HEAD"])).toString(),
    );
    const remoteHead = stripTrailingNewline(
      (await run(realDir, ["rev-parse", remoteRef])).toString(),
    );

    if (localHead === remoteHead) {
      return { status: "up-to-date", head: localHead };
    }

    if (options.mode === "read-only") {
      await run(realDir, ["reset", "--hard", remoteRef]);
      return { status: "updated", head: remoteHead };
    }

    const isAncestor = async (a: string, b: string): Promise<boolean> => {
      try {
        await exec("git", ["merge-base", "--is-ancestor", a, b], {
          cwd: realDir,
          env: gitEnv,
          windowsHide: true,
        });
        return true;
      } catch {
        return false;
      }
    };

    if (await isAncestor(localHead, remoteHead)) {
      await run(realDir, ["merge", "--ff-only", remoteRef]);
      return { status: "updated", head: remoteHead };
    }

    if (await isAncestor(remoteHead, localHead)) {
      await runRemote(["push", options.remoteUrl, "HEAD:refs/heads/main"]);
      return { status: "pushed", head: localHead };
    }

    // Diverged: attempt a clean merge first.
    try {
      await exec("git", ["merge", "--no-edit", remoteRef], {
        cwd: realDir,
        env: {
          ...gitEnv,
          GIT_AUTHOR_NAME: author.name,
          GIT_AUTHOR_EMAIL: author.email,
          GIT_COMMITTER_NAME: author.name,
          GIT_COMMITTER_EMAIL: author.email,
        },
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      });
      const mergedHead = stripTrailingNewline(
        (await run(realDir, ["rev-parse", "HEAD"])).toString(),
      );
      await runRemote(["push", options.remoteUrl, "HEAD:refs/heads/main"]);
      return { status: "merged", head: mergedHead };
    } catch {
      await run(realDir, ["merge", "--abort"], { allowFailure: true });
      const safePeerId =
        options.peerId.replace(/[^a-zA-Z0-9._-]+/gu, "-") || "local";
      const ts = new Date().toISOString().replace(/[:.]/gu, "-");
      const conflictBranch = `conflict/${safePeerId}/${ts}`;
      await runRemote([
        "push",
        options.remoteUrl,
        `HEAD:refs/heads/${conflictBranch}`,
      ]);
      await run(realDir, ["reset", "--hard", remoteRef]);
      return { status: "conflict", head: remoteHead, conflictBranch };
    }
  });
}
