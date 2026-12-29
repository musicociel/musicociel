import {
  classifyMusicociel,
  resolveArrangement,
  type ArrangementResolutionError,
  type ArrangementResolverIO,
  type ResolvedArrangement,
  type SongFormat,
} from "../../core/index.js";
import { libraryBaseUrl } from "./api.js";
import { isLocalLibraryId, localRepositories } from "./local-repositories.js";
import { repositories } from "./repositories.js";

export function isMusicocielPath(path: string): boolean {
  return /\.musicociel$/iu.test(path);
}

/**
 * Repository-backed IO for the core arrangement resolver. `readFile` can
 * override reads (e.g. commit-pinned session reads); `listFiles` can
 * override directory listings when the caller already knows them.
 */
export function clientArrangementIO(options?: {
  readFile?: (library: string, path: string) => Promise<string>;
  listFiles?: (library: string) => Promise<string[]>;
  fetcher?: typeof fetch;
}): ArrangementResolverIO {
  // RemoteRepository wraps this fetcher safely (raw `fetch` throws
  // "Illegal invocation" in browsers when invoked as a method).
  const fetcher = options?.fetcher ?? fetch;
  return {
    async read(library, path) {
      if (options?.readFile) return options.readFile(library, path);
      await repositories.init();
      const backend = await repositories.get(library, { fetcher });
      if (!backend) throw new Error(`Library not found: ${library}`);
      return backend.readText(path);
    },
    async list(library) {
      if (options?.listFiles) return options.listFiles(library);
      if (isLocalLibraryId(library)) {
        await localRepositories.init();
        const backend = localRepositories.get(library);
        if (!backend) throw new Error(`Library not found: ${library}`);
        return (await backend.list()).map((entry) => entry.path);
      }
      const response = await fetcher(
        `${libraryBaseUrl(library)}publication.json`,
        { cache: "no-store" },
      );
      if (!response.ok) {
        throw new Error(
          `Could not list library ${library}: HTTP ${response.status}`,
        );
      }
      const manifest = (await response.json()) as {
        files?: Array<{ path: string }>;
      };
      return (manifest.files ?? []).map((file) => file.path);
    },
  };
}

export interface ResolvedLibrarySong {
  /** Effective song source text after arrangement resolution. */
  text: string;
  /** Explicit format for inline leadsheets; detected from path otherwise. */
  format?: SongFormat;
  /** Library/path of the actual song content (the leaf file, or the
   * arrangement itself for inline leadsheets). */
  contentLibrary: string;
  contentPath: string;
  title?: string;
  key?: string;
  capo?: number;
  arrangement?: ResolvedArrangement;
}

export class ArrangementResolutionFailure extends Error {
  constructor(readonly resolution: ArrangementResolutionError) {
    super(
      resolution.message ?? `Arrangement resolution failed: ${resolution.code}`,
    );
    this.name = "ArrangementResolutionFailure";
  }
}

/**
 * Loads a library file as a song, resolving `.musicociel` arrangements
 * through the unified core resolver. Plain song files are returned as-is.
 * Throws ArrangementResolutionFailure for broken arrangement links and
 * Error for non-arrangement `.musicociel` files (setlists, invalid files).
 */
export async function loadLibrarySong(
  library: string,
  path: string,
  options?: {
    text?: string;
    readFile?: (library: string, path: string) => Promise<string>;
    listFiles?: (library: string) => Promise<string[]>;
    fetcher?: typeof fetch;
  },
): Promise<ResolvedLibrarySong> {
  if (!isMusicocielPath(path)) {
    const text =
      options?.text ?? (await clientArrangementIO(options).read(library, path));
    return {
      text,
      contentLibrary: library,
      contentPath: path,
    };
  }
  const io = clientArrangementIO(options);
  const text = options?.text ?? (await io.read(library, path));
  const kind = classifyMusicociel(text);
  if (kind !== "arrangement") {
    throw new Error(
      kind === "setlist"
        ? `File is a setlist, not a song arrangement: ${path}`
        : `Invalid musicociel file: ${path}`,
    );
  }
  const resolution = await resolveArrangement({ library, path }, text, io);
  if (!resolution.ok) throw new ArrangementResolutionFailure(resolution.error);
  const resolved = resolution.value;
  if (resolved.song.kind === "inline") {
    return {
      text: resolved.song.content,
      format: resolved.song.type,
      contentLibrary: resolved.song.owner.library,
      contentPath: resolved.song.owner.path,
      ...(resolved.title !== undefined ? { title: resolved.title } : {}),
      ...(resolved.key !== undefined ? { key: resolved.key } : {}),
      ...(resolved.capo !== undefined ? { capo: resolved.capo } : {}),
      arrangement: resolved,
    };
  }
  return {
    text: resolved.song.content,
    contentLibrary: resolved.song.ref.library,
    contentPath: resolved.song.ref.path,
    ...(resolved.title !== undefined ? { title: resolved.title } : {}),
    ...(resolved.key !== undefined ? { key: resolved.key } : {}),
    ...(resolved.capo !== undefined ? { capo: resolved.capo } : {}),
    arrangement: resolved,
  };
}
