import { createHash, randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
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
import { tmpdir } from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";
import {
  compressContent,
  negotiateContentEncoding,
} from "./content-encoding.js";
import type { ContentEncoding } from "./content-encoding.js";

export {
  compressContent,
  negotiateContentEncoding,
} from "./content-encoding.js";
export type { ContentEncoding } from "./content-encoding.js";

const exec = promisify(execFile);
const gitEnv = {
  ...process.env,
  GIT_LFS_SKIP_SMUDGE: "1",
  GIT_LITERAL_PATHSPECS: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
};
const gitNoLfsFilterArgs = [
  "-c",
  "filter.lfs.clean=",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.process=",
  "-c",
  "filter.lfs.required=false",
];
const locks = new Map<string, Promise<void>>();
export const gitObjectIdPattern = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export function isGitObjectId(value: string): boolean {
  return gitObjectIdPattern.test(value);
}

export interface GitFile {
  path: string;
  size: number;
  sha256: string;
  lfs?: boolean;
}

export interface LfsPointerInfo {
  oid: string;
  size: number;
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
    const result = await exec("git", [...gitNoLfsFilterArgs, ...args], {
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

async function runCatFile(
  dir: string,
  args: string[],
  objectIds: string[],
): Promise<Buffer> {
  return new Promise((resolveBatch, rejectBatch) => {
    const child = spawn("git", args, {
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
            `git ${args.join(" ")} exited with status ${code}`,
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

async function catFileBatch(dir: string, objectIds: string[]): Promise<Buffer> {
  return runCatFile(dir, ["cat-file", "--batch"], objectIds);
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
  /** Path inside the enclosing repository (`songs/`), empty at its root. */
  readonly prefix: string;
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
    parseLfsPointer?: (bytes: Uint8Array) => LfsPointerInfo | undefined;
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
  const blobMetaCache = new Map<
    string,
    { sha256: string; lfs?: LfsPointerInfo }
  >();
  const listingsInFlight = new Map<string, Promise<GitFile[]>>();
  const immutableListings = new Map<string, Promise<GitFile[]>>();

  function rememberImmutableListing(
    commit: string,
    listing: Promise<GitFile[]>,
  ): void {
    immutableListings.delete(commit);
    immutableListings.set(commit, listing);
    while (immutableListings.size > 32) {
      const oldest = immutableListings.keys().next().value;
      if (oldest === undefined) break;
      immutableListings.delete(oldest);
    }
  }

  function cachedImmutableListing(
    commit: string,
  ): Promise<GitFile[]> | undefined {
    const cached = immutableListings.get(commit);
    if (!cached) return undefined;
    immutableListings.delete(commit);
    immutableListings.set(commit, cached);
    return cached;
  }

  function copyGitFiles(files: GitFile[]): GitFile[] {
    return files.map((file) => ({ ...file }));
  }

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
    prefix,
    async head() {
      return (await run(repoDir, ["rev-parse", "HEAD"])).toString().trim();
    },
    listFiles(commit = "HEAD") {
      if (commit !== "HEAD" && !isGitObjectId(commit))
        return Promise.reject(new Error("Invalid commit reference"));
      if (commit !== "HEAD") {
        const cached = cachedImmutableListing(commit);
        if (cached) return cached.then(copyGitFiles);
      }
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
            entries
              .map(({ oid }) => oid)
              .filter((oid) => !blobMetaCache.has(oid)),
          ),
        ];
        if (uncached.length) {
          const batch = await catFileBatch(repoDir, uncached);
          for (const [oid, content] of parseCatFileBatch(batch, uncached)) {
            const lfs = options.parseLfsPointer?.(content);
            blobMetaCache.set(oid, {
              sha256: createHash("sha256").update(content).digest("hex"),
              ...(lfs ? { lfs } : {}),
            });
          }
        }
        return entries.map(({ path, oid, size }) => {
          const meta = blobMetaCache.get(oid)!;
          if (meta.lfs) {
            return {
              path: path.slice(prefix.length),
              size: meta.lfs.size,
              sha256: meta.lfs.oid,
              lfs: true,
            };
          }
          return {
            path: path.slice(prefix.length),
            size,
            sha256: meta.sha256,
          };
        });
      })();
      if (commit !== "HEAD") {
        rememberImmutableListing(commit, listing);
        void listing.catch(() => {
          if (immutableListings.get(commit) === listing)
            immutableListings.delete(commit);
        });
        return listing.then(copyGitFiles);
      }
      const currentListing = listing.finally(() => {
        if (listingsInFlight.get(commit) === currentListing)
          listingsInFlight.delete(commit);
      });
      listingsInFlight.set(commit, currentListing);
      return currentListing;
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

export interface ReadApiOptions {
  parseLfsPointer?: (bytes: Uint8Array) => LfsPointerInfo | undefined;
  serveLfsObject?: (
    library: string,
    oid: string,
    req: IncomingMessage,
    res: ServerResponse,
    options: { contentType: string; cacheControl: string },
  ) => Promise<boolean>;
}

interface PublicationManifestCacheEntry {
  json: string;
  encodings: Partial<Record<ContentEncoding, Promise<Buffer>>>;
}

function rememberPublicationManifest(
  cache: Map<string, Promise<PublicationManifestCacheEntry>>,
  key: string,
  value: Promise<PublicationManifestCacheEntry>,
): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > 64) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function cachedPublicationManifest(
  cache: Map<string, Promise<PublicationManifestCacheEntry>>,
  key: string,
): Promise<PublicationManifestCacheEntry> | undefined {
  const cached = cache.get(key);
  if (!cached) return undefined;
  cache.delete(key);
  cache.set(key, cached);
  return cached;
}

export function createReadApi(
  libraries: Map<string, WorkingCopy>,
  authorize?: ReadApiAuthorizer,
  options: ReadApiOptions = {},
) {
  const publicationManifests = new Map<
    string,
    Promise<PublicationManifestCacheEntry>
  >();

  async function loadPublicationManifest(
    name: string,
    library: WorkingCopy,
    commit: string,
  ): Promise<PublicationManifestCacheEntry> {
    const cacheKey = `${name}\0${commit}`;
    let manifestPromise = cachedPublicationManifest(
      publicationManifests,
      cacheKey,
    );
    if (!manifestPromise) {
      manifestPromise = (async () => ({
        json: JSON.stringify({
          format: 1,
          version: commit,
          generated: new Date().toISOString(),
          base: `at/${commit}/`,
          files: await library.listFiles(commit),
        }),
        encodings: {},
      }))();
      rememberPublicationManifest(
        publicationManifests,
        cacheKey,
        manifestPromise,
      );
      void manifestPromise.catch(() => {
        if (publicationManifests.get(cacheKey) === manifestPromise)
          publicationManifests.delete(cacheKey);
      });
    }
    return manifestPromise;
  }

  function compressedPublication(
    manifest: PublicationManifestCacheEntry,
    encoding: ContentEncoding,
  ): Promise<Buffer> {
    let compressed = manifest.encodings[encoding];
    if (!compressed) {
      compressed = compressContent(manifest.json, encoding);
      manifest.encodings[encoding] = compressed;
      void compressed.catch(() => {
        if (manifest.encodings[encoding] === compressed)
          delete manifest.encodings[encoding];
      });
    }
    return compressed;
  }

  const handleReadApi = async function handleReadApi(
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
            Vary: "Accept-Encoding",
          })
          .end();
        return true;
      }
      const manifest = await loadPublicationManifest(name, library, commit);
      const encoding =
        manifest.json.length >= 512
          ? negotiateContentEncoding(req.headers["accept-encoding"])
          : undefined;
      const body = encoding
        ? await compressedPublication(manifest, encoding)
        : manifest.json;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        ETag: etag,
        "Cache-Control": "no-cache",
        Vary: "Accept-Encoding",
        ...(encoding ? { "Content-Encoding": encoding } : {}),
      });
      res.end(body);
      return true;
    }
    const isReadMethod = req.method === "GET" || req.method === "HEAD";
    const isCurrentPath = parts[3] === "files" && isReadMethod;
    const isPinnedPath = parts[3] === "at" && isReadMethod;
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
      if (
        url.searchParams.get("raw") !== "1" &&
        options.parseLfsPointer &&
        options.serveLfsObject
      ) {
        const pointer = options.parseLfsPointer(bytes);
        if (pointer) {
          const served = await options.serveLfsObject(
            name,
            pointer.oid,
            req,
            res,
            {
              contentType: contentType(path),
              cacheControl: `${authorize ? "private" : "public"}, max-age=31536000, immutable`,
            },
          );
          if (!served) res.writeHead(404).end();
          return true;
        }
      }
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
        "Content-Length": bytes.byteLength,
        ETag: etag,
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : bytes);
      return true;
    }
    return false;
  };
  return Object.assign(handleReadApi, {
    warmPublications: async () => {
      await Promise.all(
        [...libraries].map(async ([name, library]) => {
          const commit = await library.head();
          const manifest = await loadPublicationManifest(name, library, commit);
          if (manifest.json.length >= 512)
            await compressedPublication(manifest, "br");
        }),
      );
    },
  });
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
        ".opus": "audio/ogg; codecs=opus",
        ".ogg": "audio/ogg",
        ".oga": "audio/ogg",
        ".webm": "audio/webm",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".flac": "audio/flac",
        ".m4a": "audio/mp4",
        ".mp4": "audio/mp4",
        ".aac": "audio/aac",
      } as Record<string, string>
    )[ext] ?? (ext ? "application/octet-stream" : "text/plain; charset=utf-8")
  );
}

export interface SmartHttpOptions {
  subPath: string;
  allowPush: boolean;
  /** Allows non-fast-forward updates inside an otherwise permitted push. */
  allowForcePush?: boolean;
  onPushComplete?: () => void | Promise<void>;
}

function pktLine(line: string): string {
  return `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;
}

async function hasHooksInsideWorkingTree(realDir: string): Promise<boolean> {
  const [gitDirOut, hooksOut] = await Promise.all([
    run(realDir, ["rev-parse", "--git-dir"]),
    run(realDir, ["rev-parse", "--git-path", "hooks"]),
  ]);
  const resolvedGitDir = resolve(
    realDir,
    stripTrailingNewline(gitDirOut.toString()),
  );
  const resolvedHooksDir = resolve(
    realDir,
    stripTrailingNewline(hooksOut.toString()),
  );
  const realGitDir = await realPathOrResolved(resolvedGitDir);
  const realHooksDir = await realPathOrResolved(resolvedHooksDir);
  const isInWorkTree = (candidate: string): boolean =>
    isWithinPath(realDir, candidate) &&
    !isWithinPath(resolvedGitDir, candidate) &&
    !isWithinPath(realGitDir, candidate);
  return isInWorkTree(resolvedHooksDir) || isInWorkTree(realHooksDir);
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
    if (service === "git-receive-pack") {
      if (!options.allowPush) {
        res.writeHead(403).end("Push is disabled for this repository");
        return true;
      }
      if (await hasHooksInsideWorkingTree(realDir)) {
        res
          .writeHead(403)
          .end("Push is disabled while Git hooks live inside the working tree");
        return true;
      }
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
    if (service === "git-receive-pack") {
      if (!options.allowPush) {
        res.writeHead(403).end("Push is disabled for this repository");
        return true;
      }
      if (await hasHooksInsideWorkingTree(realDir)) {
        res
          .writeHead(403)
          .end("Push is disabled while Git hooks live inside the working tree");
        return true;
      }
    }
    const subcommand = service.slice(4);
    const executeRpc = async (): Promise<boolean> => {
      if (req.destroyed || res.destroyed) return false;
      if (service === "git-receive-pack") {
        await run(realDir, [
          "config",
          "receive.denyCurrentBranch",
          "updateInstead",
        ]);
      }
      if (req.destroyed || res.destroyed) return false;
      return new Promise<boolean>((resolveRpc, rejectRpc) => {
        const args =
          service === "git-receive-pack"
            ? [
                ...gitNoLfsFilterArgs,
                "-c",
                `receive.denyNonFastForwards=${
                  options.allowForcePush ? "false" : "true"
                }`,
                "-c",
                "receive.denyDeletes=true",
                "-c",
                "receive.fsckObjects=true",
                subcommand,
                "--stateless-rpc",
                realDir,
              ]
            : [...gitNoLfsFilterArgs, subcommand, "--stateless-rpc", realDir];
        const child = spawn("git", args, {
          cwd: realDir,
          env: gitEnv,
          windowsHide: true,
        });
        child.stderr.resume();

        let settled = false;
        let aborted = false;
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        let gunzip: ReturnType<typeof createGunzip> | undefined;

        const cleanupListeners = (): void => {
          if (killTimer) {
            clearTimeout(killTimer);
            killTimer = undefined;
          }
          req.off("aborted", onAbort);
          req.off("error", onAbort);
          res.off("close", onResClose);
        };

        const finish = (ok: boolean): void => {
          if (settled) return;
          settled = true;
          cleanupListeners();
          if (res.headersSent && !res.writableEnded && !res.destroyed) {
            res.end();
          }
          resolveRpc(ok);
        };

        const terminateChild = (): void => {
          if (aborted) return;
          aborted = true;
          if (gunzip) {
            req.unpipe(gunzip);
            gunzip.unpipe(child.stdin);
            gunzip.destroy();
          } else {
            req.unpipe(child.stdin);
          }
          if (!child.stdin.destroyed) {
            child.stdin.destroy();
          }
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGTERM");
            killTimer = setTimeout(() => {
              if (child.exitCode === null && child.signalCode === null) {
                child.kill("SIGKILL");
              }
            }, 2000);
            killTimer.unref();
          }
        };

        const onAbort = (): void => {
          terminateChild();
        };

        const onResClose = (): void => {
          if (!res.writableEnded) {
            terminateChild();
          }
        };

        req.on("aborted", onAbort);
        req.on("error", onAbort);
        res.on("close", onResClose);

        child.on("error", (err) => {
          if (settled) return;
          if (!res.headersSent) {
            settled = true;
            cleanupListeners();
            rejectRpc(err);
            return;
          }
          finish(false);
        });

        res.writeHead(200, {
          "Content-Type": `application/x-${service}-result`,
          "Cache-Control": "no-cache",
        });
        child.stdout.pipe(res);

        child.stdin.on("error", () => undefined);
        const encoding = (req.headers["content-encoding"] ?? "").toLowerCase();
        if (encoding === "gzip") {
          gunzip = createGunzip();
          gunzip.on("error", () => {
            terminateChild();
          });
          req.pipe(gunzip).pipe(child.stdin);
        } else {
          req.pipe(child.stdin);
        }

        if (req.destroyed || res.destroyed) {
          terminateChild();
        }

        child.on("close", (code, signal) => {
          const ok = code === 0 && signal === null && !aborted;
          finish(ok);
        });
      });
    };

    if (service === "git-receive-pack") {
      const ok = await withLock(realDir, executeRpc);
      if (ok) await options.onPushComplete?.();
    } else {
      await executeRpc();
    }
    return true;
  }

  return false;
}

/** Gives Git the header in a private file: arguments and variables are easier to leak. */
async function withRemoteGitEnv<T>(
  authHeader: string | undefined,
  use: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  if (!authHeader) return use(gitEnv);
  const dir = await mkdtemp(join(tmpdir(), "git-auth-"));
  try {
    const path = join(dir, "config");
    await writeFile(
      path,
      `[http]\n\textraHeader = ${JSON.stringify(authHeader)}\n`,
      { mode: 0o600 },
    );
    return await use({
      ...gitEnv,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "include.path",
      GIT_CONFIG_VALUE_0: path,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type PeerRepoSyncResult =
  | { status: "up-to-date"; head: string }
  | { status: "updated"; head: string }
  | { status: "pushed"; head: string }
  | { status: "merged"; head: string }
  | { status: "conflict"; head: string; conflictBranch: string };

/** Text files of one commit, by path. */
export type RepoFiles = ReadonlyMap<string, string>;

export type RepoFilesMerger = (
  base: RepoFiles,
  ours: RepoFiles,
  theirs: RepoFiles,
) => ReadonlyMap<string, string>;

async function runWithInput(
  dir: string,
  args: string[],
  input: string,
  env: NodeJS.ProcessEnv = gitEnv,
): Promise<string> {
  const pending = exec("git", args, { cwd: dir, env, windowsHide: true });
  // A command that exits without reading its input reports through its status.
  pending.child.stdin?.on("error", () => undefined);
  pending.child.stdin?.end(input);
  return stripTrailingNewline((await pending).stdout);
}

async function readRepoFiles(
  dir: string,
  commit: string | undefined,
): Promise<Map<string, string>> {
  if (!commit) return new Map();
  const entries = (await run(dir, ["ls-tree", "-r", "-z", commit]))
    .toString()
    .split("\0")
    .flatMap((line) => {
      const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/su.exec(line);
      return match ? [{ oid: match[1]!, path: match[2]! }] : [];
    });
  if (!entries.length) return new Map();
  const oids = [...new Set(entries.map(({ oid }) => oid))];
  const blobs = parseCatFileBatch(await catFileBatch(dir, oids), oids);
  return new Map(
    entries.map(({ oid, path }) => [path, blobs.get(oid)!.toString("utf8")]),
  );
}

/** Commits the merger's result on top of both heads, without touching the working tree. */
async function createMergeCommit(
  dir: string,
  heads: { base?: string; ours: string; theirs: string },
  merger: RepoFilesMerger,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const [base, ours, theirs] = await Promise.all([
    readRepoFiles(dir, heads.base),
    readRepoFiles(dir, heads.ours),
    readRepoFiles(dir, heads.theirs),
  ]);
  const merged = merger(base, ours, theirs);
  const updates: string[] = [];
  for (const path of theirs.keys())
    if (!merged.has(path))
      updates.push(`0 ${"0".repeat(heads.theirs.length)}\t${path}\0`);
  for (const [path, content] of merged) {
    if (theirs.get(path) === content) continue;
    const oid = await runWithInput(
      dir,
      ["hash-object", "-w", "--stdin"],
      content,
    );
    updates.push(`100644 ${oid}\t${safePath(path)}\0`);
  }
  // Nothing of ours survives: adopt their commit instead of an empty merge.
  if (!updates.length) return heads.theirs;
  const gitDir = stripTrailingNewline(
    (await run(dir, ["rev-parse", "--absolute-git-dir"])).toString(),
  );
  const indexFile = join(
    gitDir,
    `merge-index-${randomBytes(8).toString("hex")}`,
  );
  const indexEnv = { ...env, GIT_INDEX_FILE: indexFile };
  try {
    await runWithInput(dir, ["read-tree", heads.theirs], "", indexEnv);
    await runWithInput(
      dir,
      ["update-index", "-z", "--index-info"],
      updates.join(""),
      indexEnv,
    );
    const tree = await runWithInput(dir, ["write-tree"], "", indexEnv);
    return await runWithInput(
      dir,
      ["commit-tree", tree, "-p", heads.ours, "-p", heads.theirs],
      "Merge peer changes",
      env,
    );
  } finally {
    await unlink(indexFile).catch(() => undefined);
  }
}

const MAX_SYNC_ATTEMPTS = 3;

/**
 * Synchronizes `main` with a remote in both directions. Diverged histories are
 * merged by `mergeFiles` when given, otherwise by Git, where a conflict keeps
 * the remote version and saves ours in a `conflict/<peer>/<time>` branch.
 */
export async function syncRepoWithRemote(
  repoDir: string,
  options: {
    remoteUrl: string;
    authHeader?: string;
    peerId: string;
    author?: { name: string; email: string };
    mergeFiles?: RepoFilesMerger;
    /** Stops waiting for the remote; local steps still run to their end. */
    signal?: AbortSignal;
  },
): Promise<PeerRepoSyncResult> {
  const realDir = await realPathOrResolved(resolve(repoDir));
  const runRemote = (args: string[]) =>
    withRemoteGitEnv(options.authHeader, (env) =>
      exec("git", args, {
        cwd: realDir,
        env,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        ...(options.signal ? { signal: options.signal } : {}),
      }),
    );
  const author = options.author ?? {
    name: "Musicociel Peer Sync",
    email: "sync@musicociel.local",
  };
  const authorEnv = {
    ...gitEnv,
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
  const remoteRef = "refs/remotes/peer/main";
  const revParse = async (ref: string) =>
    stripTrailingNewline((await run(realDir, ["rev-parse", ref])).toString());
  const isEmpty = async (commit: string) =>
    !(await run(realDir, ["ls-tree", commit])).toString();

  async function syncOnce(): Promise<{
    result: PeerRepoSyncResult;
    push: boolean;
  }> {
    await runRemote([
      "fetch",
      "--no-tags",
      "--",
      options.remoteUrl,
      `+refs/heads/main:${remoteRef}`,
    ]);
    const localHead = await revParse("HEAD");
    const remoteHead = await revParse(remoteRef);
    const done = (result: PeerRepoSyncResult, push = false) => ({
      result,
      push,
    });
    if (localHead === remoteHead)
      return done({ status: "up-to-date", head: localHead });

    const base =
      stripTrailingNewline(
        (
          await run(realDir, ["merge-base", localHead, remoteHead], {
            allowFailure: true,
          })
        ).toString(),
      ) || undefined;
    if (base === localHead) {
      await run(realDir, ["merge", "--ff-only", remoteRef]);
      return done({ status: "updated", head: remoteHead });
    }
    if (base === remoteHead)
      return done({ status: "pushed", head: localHead }, true);

    if (options.mergeFiles) {
      const merged = await createMergeCommit(
        realDir,
        { ...(base ? { base } : {}), ours: localHead, theirs: remoteHead },
        options.mergeFiles,
        authorEnv,
      );
      await run(realDir, ["reset", "--keep", merged]);
      return merged === remoteHead
        ? done({ status: "updated", head: remoteHead })
        : done({ status: "merged", head: merged }, true);
    }

    if (!base && (await isEmpty(localHead))) {
      await run(realDir, ["reset", "--hard", remoteRef]);
      return done({ status: "updated", head: remoteHead });
    }
    try {
      await exec(
        "git",
        [
          "merge",
          "--no-edit",
          ...(base ? [] : ["--allow-unrelated-histories"]),
          remoteRef,
        ],
        {
          cwd: realDir,
          env: authorEnv,
          maxBuffer: 64 * 1024 * 1024,
          windowsHide: true,
        },
      );
    } catch {
      await run(realDir, ["merge", "--abort"], { allowFailure: true });
      const safePeerId =
        options.peerId.replace(/[^a-zA-Z0-9._-]+/gu, "-") || "local";
      const ts = new Date().toISOString().replace(/[:.]/gu, "-");
      const conflictBranch = `conflict/${safePeerId}/${ts}`;
      await runRemote([
        "push",
        "--",
        options.remoteUrl,
        `HEAD:refs/heads/${conflictBranch}`,
      ]);
      await run(realDir, ["reset", "--hard", remoteRef]);
      return done({ status: "conflict", head: remoteHead, conflictBranch });
    }
    return done({ status: "merged", head: await revParse("HEAD") }, true);
  }

  return withLock(realDir, async () => {
    if (await hasHooksInsideWorkingTree(realDir))
      throw new Error(
        "Sync is disabled while Git hooks live inside the working tree",
      );
    for (let attempt = 1; ; attempt += 1) {
      const { result, push } = await syncOnce();
      if (!push) return result;
      try {
        await runRemote([
          "push",
          "--",
          options.remoteUrl,
          "HEAD:refs/heads/main",
        ]);
        return result;
      } catch (error) {
        // The remote may have moved since the fetch: merge again.
        if (attempt >= MAX_SYNC_ATTEMPTS) throw error;
      }
    }
  });
}

const DEFAULT_MAX_LFS_POINTER_BYTES = 1024;
const CAT_FILE_CHUNK_SIZE = 2000;

/**
 * Lists deduplicated LFS pointers found in blobs reachable from `ref` (default
 * `HEAD`). When `sinceCommit` exists in the repository, only objects newly
 * reachable in `sinceCommit..ref` are scanned.
 */
export async function listReachableLfsPointers(
  repoDir: string,
  parseLfsPointer: (bytes: Uint8Array) => LfsPointerInfo | undefined,
  options: {
    ref?: string;
    sinceCommit?: string;
    maxPointerBytes?: number;
  } = {},
): Promise<LfsPointerInfo[]> {
  const realDir = await realPathOrResolved(resolve(repoDir));
  const ref = options.ref ?? "HEAD";
  if (!ref || ref.startsWith("-")) {
    throw new Error(`Invalid Git ref: ${ref}`);
  }
  const maxPointerBytes =
    options.maxPointerBytes ?? DEFAULT_MAX_LFS_POINTER_BYTES;
  const range =
    options.sinceCommit &&
    isGitObjectId(options.sinceCommit) &&
    (await commitExists(realDir, options.sinceCommit))
      ? `${options.sinceCommit}..${ref}`
      : ref;

  const revList = (
    await run(realDir, ["rev-list", "--objects", "--no-object-names", range])
  ).toString();
  const objectIds = revList
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!objectIds.length) return [];

  const candidateBlobs: string[] = [];
  for (let i = 0; i < objectIds.length; i += CAT_FILE_CHUNK_SIZE) {
    const chunk = objectIds.slice(i, i + CAT_FILE_CHUNK_SIZE);
    const meta = (
      await runCatFile(
        realDir,
        ["cat-file", "--batch-check=%(objecttype) %(objectsize) %(objectname)"],
        chunk,
      )
    ).toString("utf8");
    for (const line of meta.split(/\r?\n/u)) {
      if (!line) continue;
      const [type, sizeText, oid] = line.split(" ");
      if (type !== "blob" || !oid || !sizeText) continue;
      const size = Number(sizeText);
      if (Number.isSafeInteger(size) && size > 0 && size <= maxPointerBytes) {
        candidateBlobs.push(oid);
      }
    }
  }
  if (!candidateBlobs.length) return [];

  const pointers = new Map<string, LfsPointerInfo>();
  for (let i = 0; i < candidateBlobs.length; i += CAT_FILE_CHUNK_SIZE) {
    const chunk = candidateBlobs.slice(i, i + CAT_FILE_CHUNK_SIZE);
    const batch = await catFileBatch(realDir, chunk);
    for (const content of parseCatFileBatch(batch, chunk).values()) {
      const pointer = parseLfsPointer(content);
      if (pointer && !pointers.has(pointer.oid)) {
        pointers.set(pointer.oid, pointer);
      }
    }
  }
  return [...pointers.values()];
}
