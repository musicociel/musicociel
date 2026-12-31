import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseArrangement, resolveReference } from "@musicociel/format";
import { parseLfsPointer } from "@musicociel/git-lfs";
import { buildPublication } from "@musicociel/publication/build";
import { scanLibrary } from "../core/index.js";
import { mergeStaticUiConfig } from "../protocol/ui-config.js";
import { parsePublishUiOverride } from "./ui-yaml.js";

const execFileAsync = promisify(execFile);

export interface PublishSource {
  dir: string;
  name?: string;
}

export interface PublishOptions {
  sources: PublishSource[];
  outDir: string;
  clientDir?: string;
  uiFile?: string;
  includeAudio?: boolean;
  lfsDir?: string;
}

export interface PublishedLibrary {
  name: string;
  head: string;
  files: number;
  songs: number;
  setlists: number;
}

export interface PublishResult {
  outDir: string;
  libraries: PublishedLibrary[];
}

function packageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return basename(here) === "lib"
    ? resolve(here, "..")
    : resolve(here, "../..");
}

async function resolveDefaultClientDir(): Promise<string> {
  const clientDir = join(packageRoot(), "build", "client");
  const info = await stat(clientDir).catch(() => undefined);
  if (info?.isDirectory()) return clientDir;
  throw new Error(
    "Client build not found. Run `npm run build` before publishing.",
  );
}

function sanitizeLibraryName(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+/u, "")
    .replace(/(?<!-)-+$/u, "");
  if (!trimmed || trimmed === "." || trimmed === "..") return "library";
  return trimmed;
}

async function collectFiles(
  rootDir: string,
  prefix = "",
): Promise<Array<{ path: string; fullPath: string }>> {
  const entries = await readdir(prefix ? join(rootDir, prefix) : rootDir, {
    withFileTypes: true,
  });
  const results: Array<{ path: string; fullPath: string }> = [];
  for (const entry of entries) {
    if (
      entry.name.startsWith(".") ||
      entry.name === "node_modules" ||
      entry.isSymbolicLink()
    ) {
      continue;
    }
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = join(rootDir, ...rel.split("/"));
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(rootDir, rel)));
    } else if (entry.isFile()) {
      results.push({ path: rel, fullPath });
    }
  }
  return results;
}

async function resolveVersion(
  sourceDir: string,
  files: Array<{ path: string; content: Uint8Array }>,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: sourceDir,
    });
    const head = stdout.trim();
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) return head;
  } catch {
    // Not a git repository (or no commits yet): compute a deterministic 40-char hash.
  }
  const hash = createHash("sha1");
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  for (const file of sorted) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(createHash("sha256").update(file.content).digest("hex"));
    hash.update("\n");
  }
  return hash.digest("hex");
}

export async function publishSite(
  options: PublishOptions,
): Promise<PublishResult> {
  const uiOverride = options.uiFile
    ? parsePublishUiOverride(await readFile(options.uiFile, "utf8"))
    : {};
  const uiConfig = mergeStaticUiConfig(uiOverride);
  const outDir = resolve(options.outDir);
  const clientDir = options.clientDir
    ? resolve(options.clientDir)
    : await resolveDefaultClientDir();

  await mkdir(outDir, { recursive: true });
  await cp(clientDir, outDir, { recursive: true });
  await writeFile(join(outDir, ".nojekyll"), "", "utf8");

  const publicationsRoot = join(outDir, "publications");
  await rm(publicationsRoot, { recursive: true, force: true });
  await mkdir(publicationsRoot, { recursive: true });

  const seenNames = new Set<string>();
  const libraries: PublishedLibrary[] = [];
  const manifestEntries: Array<{
    id: string;
    name: string;
    head: string;
    public: boolean;
    rights: { view: boolean; edit: boolean; admin: boolean };
  }> = [];

  for (const source of options.sources) {
    const sourceDir = resolve(source.dir);
    const info = await stat(sourceDir);
    if (!info.isDirectory()) {
      throw new Error(`Source path is not a directory: ${source.dir}`);
    }
    const name = sanitizeLibraryName(source.name ?? basename(sourceDir));
    if (seenNames.has(name)) {
      throw new Error(`Duplicate library name: ${name}`);
    }
    seenNames.add(name);

    const discovered = await collectFiles(sourceDir);
    const rawByPath = new Map<string, Uint8Array>();
    const scan = await scanLibrary({
      files: discovered.map((entry) => ({ path: entry.path })),
      read: async (relPath) => {
        const entry = discovered.find((item) => item.path === relPath);
        if (!entry) throw new Error(`File not found: ${relPath}`);
        let bytes = rawByPath.get(relPath);
        if (!bytes) {
          bytes = new Uint8Array(await readFile(entry.fullPath));
          rawByPath.set(relPath, bytes);
        }
        return new TextDecoder().decode(bytes);
      },
    });

    const selectedPaths = new Set<string>([
      ...scan.songs.map((song) => song.path),
      ...scan.setlists,
    ]);
    const audioPaths = new Set<string>();
    if (options.includeAudio) {
      for (const song of scan.songs) {
        if (!song.arrangementPath) continue;
        selectedPaths.add(song.arrangementPath);
        const arrBytes = rawByPath.get(song.arrangementPath);
        if (!arrBytes) continue;
        try {
          const arrangement = parseArrangement(
            new TextDecoder().decode(arrBytes),
          );
          for (const track of arrangement.tracks ?? []) {
            if (typeof track.file !== "string") continue;
            const resolved = resolveReference(song.arrangementPath, track.file);
            audioPaths.add(resolved);
            selectedPaths.add(resolved);
          }
        } catch {
          // Ignore malformed arrangement files
        }
      }
    }
    const selectedFiles: Array<{
      path: string;
      content: Uint8Array;
      lfs?: boolean;
    }> = [];
    for (const relPath of [...selectedPaths].sort((a, b) =>
      a.localeCompare(b),
    )) {
      const entry = discovered.find((item) => item.path === relPath);
      if (!entry) continue;
      let content =
        rawByPath.get(relPath) ??
        new Uint8Array(await readFile(entry.fullPath));
      const pointer = parseLfsPointer(content);
      if (pointer) {
        if (!options.includeAudio) continue;
        let resolvedBytes: Uint8Array | undefined;
        if (options.lfsDir) {
          for (const candidate of [
            join(options.lfsDir, name, pointer.oid),
            join(options.lfsDir, pointer.oid),
          ]) {
            try {
              resolvedBytes = new Uint8Array(await readFile(candidate));
              break;
            } catch {
              // Try next candidate
            }
          }
        }
        if (!resolvedBytes) continue;
        content = resolvedBytes;
      }
      selectedFiles.push({
        path: relPath,
        content,
        ...(pointer || audioPaths.has(relPath) ? { lfs: true } : {}),
      });
    }

    const version = await resolveVersion(sourceDir, selectedFiles);
    const publication = buildPublication(selectedFiles, version, {
      base: "files/",
    });

    const libDir = join(publicationsRoot, name);
    const filesDir = join(libDir, "files");
    await mkdir(filesDir, { recursive: true });
    for (const file of selectedFiles) {
      const target = join(filesDir, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }
    await writeFile(
      join(libDir, "publication.json"),
      `${JSON.stringify(publication, null, 2)}\n`,
      "utf8",
    );

    libraries.push({
      name,
      head: version,
      files: selectedFiles.length,
      songs: scan.songs.length,
      setlists: scan.setlists.length,
    });
    manifestEntries.push({
      id: name,
      name,
      head: version,
      public: true,
      rights: { view: true, edit: false, admin: false },
    });
  }

  await writeFile(
    join(outDir, "publications.json"),
    `${JSON.stringify(manifestEntries, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    join(outDir, "ui.json"),
    `${JSON.stringify(uiConfig, null, 2)}\n`,
    "utf8",
  );

  return { outDir, libraries };
}

export function publishUsageText(): string {
  return [
    "Usage: musicociel publish [source...] --out <dir> [--name <library>]",
    "",
    "Build a self-contained static Musicociel site (GitHub Pages / CDN / offline).",
    "",
    "Options:",
    "  -o, --out <dir>       Output directory for the static site (required)",
    "  --name <library>      Library name (can be repeated once per source)",
    "  --include-audio       Include arrangement audio tracks in the static site",
    "  --ui <file>           Override static ui.json settings",
    "  -h, --help            Show this help message",
  ].join("\n");
}

export async function runPublishCli(
  args: string[],
  options: {
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
    clientDir?: string;
  } = {},
): Promise<number> {
  const stdout = options.stdout ?? ((line: string) => console.log(line));
  const stderr = options.stderr ?? ((line: string) => console.error(line));

  if (args.includes("-h") || args.includes("--help") || args.length === 0) {
    stdout(publishUsageText());
    return 0;
  }

  const dirs: string[] = [];
  const names: string[] = [];
  let outDir = "";
  let uiFile: string | undefined;
  let includeAudio = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--out" || arg === "-o") {
      const value = args[++i];
      if (!value) {
        stderr("Missing value for --out");
        return 1;
      }
      outDir = value;
    } else if (arg.startsWith("--out=")) {
      outDir = arg.slice("--out=".length);
    } else if (arg === "--ui") {
      const value = args[++i];
      if (!value) {
        stderr("Missing value for --ui");
        return 1;
      }
      uiFile = value;
    } else if (arg.startsWith("--ui=")) {
      uiFile = arg.slice("--ui=".length);
    } else if (arg === "--name") {
      const value = args[++i];
      if (!value) {
        stderr("Missing value for --name");
        return 1;
      }
      names.push(value);
    } else if (arg.startsWith("--name=")) {
      names.push(arg.slice("--name=".length));
    } else if (arg === "--include-audio") {
      includeAudio = true;
    } else if (arg.startsWith("-")) {
      stderr(`Unknown option: ${arg}`);
      return 1;
    } else {
      dirs.push(arg);
    }
  }

  if (!outDir) {
    stderr("Missing required option: --out <dir>");
    return 1;
  }
  if (names.length > dirs.length) {
    stderr("More --name options provided than source directories.");
    return 1;
  }

  try {
    const result = await publishSite({
      outDir,
      sources: dirs.map((dir, index) => ({
        dir,
        ...(names[index] ? { name: names[index] } : {}),
      })),
      ...(uiFile ? { uiFile } : {}),
      ...(includeAudio ? { includeAudio: true } : {}),
      ...(options.clientDir ? { clientDir: options.clientDir } : {}),
    });
    for (const lib of result.libraries) {
      stdout(
        `Published "${lib.name}" (${lib.songs} song(s), ${lib.setlists} setlist(s), head ${lib.head.slice(0, 12)})`,
      );
    }
    stdout(`Static site written to ${result.outDir}`);
    return 0;
  } catch (error) {
    stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
