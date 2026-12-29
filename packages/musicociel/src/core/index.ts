import {
  parse as parseChordPro,
  metadata as chordProMetadata,
} from "@musicociel/chordpro";
import {
  isSetlist,
  parseArrangement,
  parseSetlist,
  resolveSetlistReference,
} from "@musicociel/format";
import { parse as parseOpenSong, toChordPro } from "@musicociel/opensong";

const chordProExtensions = new Set([
  ".cho",
  ".crd",
  ".chopro",
  ".chordpro",
  ".pro",
]);
const opensongExtension = ".opensong";
const xmlExtension = ".xml";
const setlistExtension = ".musicociel";

export type SongFormat = "chordpro" | "opensong";

/**
 * Structural copies of the format package arrangement types. Core
 * declarations must stay self-contained for the published package, so these
 * mirror the format shapes (keep in sync) instead of importing them.
 */
export interface CoreInlineLeadsheet {
  type: SongFormat;
  content: string;
}

export interface CoreArrangementClip {
  id: string;
  start: number;
  trimStart: number;
  duration: number;
}

export interface CoreArrangementTrack {
  id: string;
  name: string;
  file: string;
  type?: "audio";
  offset?: number;
  gain?: number;
  pan?: number;
  clips?: CoreArrangementClip[];
}

export interface CoreArrangementMarker {
  time: number;
  position: {
    section: number;
  };
}

export interface CoreArrangement {
  format: "musicociel/1";
  type?: "arrangement";
  extends?: string;
  leadsheet?: CoreInlineLeadsheet;
  title?: string;
  key?: string;
  capo?: number;
  tracks?: CoreArrangementTrack[];
  markers?: CoreArrangementMarker[];
}

interface CoreSong {
  source: string;
  lines: Array<{
    type: "directive" | "comment" | "empty" | "lyrics" | "raw";
    raw: string;
    ending: string;
    name?: string;
    args?: string;
    segments?: Array<{ chord?: string; lyrics: string }>;
  }>;
}

export interface SongSummary {
  path: string;
  title: string;
  artist?: string;
  key?: string;
  arrangementPath?: string;
  trackCount?: number;
}

/** A titled song arrangement exposed as its own scan/search entry. */
export interface ArrangementScanEntry {
  /** The arrangement `.musicociel` path — the entry identity. */
  path: string;
  title: string;
  artist?: string;
  key?: string;
  /** Resolved leaf song path in the same library, when resolution succeeded. */
  songPath?: string;
  trackCount?: number;
}

export interface LibraryScan {
  songs: SongSummary[];
  setlists: string[];
  arrangements?: ArrangementScanEntry[];
}

export interface LibraryScanSource {
  files: Array<{ path: string }>;
  read(path: string): Promise<string>;
}

export function songTitleFromPath(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
}

function isExtensionless(path: string): boolean {
  const name = path.split("/").at(-1) ?? path;
  return !name.includes(".");
}

function hasOpenSongRoot(text: string): boolean {
  let prefix = text.slice(0, 2048);
  prefix = prefix.replace(/^\uFEFF/u, "").trimStart();
  while (true) {
    const declaration = /^<\?xml\b[\s\S]*?\?>/iu.exec(prefix);
    if (declaration) {
      prefix = prefix.slice(declaration[0].length).trimStart();
      continue;
    }
    const comment = /^<!--[\s\S]*?-->/u.exec(prefix);
    if (comment) {
      prefix = prefix.slice(comment[0].length).trimStart();
      continue;
    }
    break;
  }
  const root = /^<song(?=[\s/>])([^>]*)>/u.exec(prefix);
  return Boolean(
    root && !/(?:^|\s)xmlns(?::[\w.-]+)?\s*=/iu.test(root[1] ?? ""),
  );
}

export function songFormat(
  path: string,
  text?: string,
): SongFormat | undefined {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const extension = dot > lower.lastIndexOf("/") ? lower.slice(dot) : "";
  if (chordProExtensions.has(extension)) return "chordpro";
  if (extension === opensongExtension) return "opensong";
  if (
    (extension === xmlExtension || isExtensionless(path)) &&
    text !== undefined &&
    text.length <= 1024 * 1024 &&
    hasOpenSongRoot(text)
  )
    return "opensong";
  return undefined;
}

export function parseSong(
  path: string,
  text: string,
  format: SongFormat | undefined = songFormat(path, text),
): CoreSong {
  return format === "opensong"
    ? toChordPro(parseOpenSong(text))
    : parseChordPro(text);
}

export function parseSongOrEmpty(
  path: string,
  text: string,
  format?: SongFormat,
): { song: CoreSong; error?: never } | { song: CoreSong; error: unknown } {
  try {
    return { song: parseSong(path, text, format) };
  } catch (error) {
    return { song: parseChordPro(""), error };
  }
}

export function extractSongMetadata(path: string, text: string): SongSummary {
  const fallback = songTitleFromPath(path);
  try {
    const metadata = chordProMetadata(parseSong(path, text));
    return {
      path,
      title:
        typeof metadata.title === "string" && metadata.title.trim()
          ? metadata.title
          : fallback,
      ...(typeof metadata.artist === "string"
        ? { artist: metadata.artist }
        : {}),
      ...(typeof metadata.key === "string" ? { key: metadata.key } : {}),
    };
  } catch {
    return { path, title: fallback };
  }
}

function splitDirAndStem(path: string): { dir: string; stem: string } {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return { dir, stem };
}

export async function scanLibrary(
  library: LibraryScanSource,
): Promise<LibraryScan> {
  const songs: SongSummary[] = [];
  const songsByPath = new Map<string, SongSummary>();
  const setlists: string[] = [];
  const arrangements: Array<{ path: string; arrangement: CoreArrangement }> =
    [];

  for (const file of library.files) {
    const lower = file.path.toLowerCase();
    const dot = lower.lastIndexOf(".");
    const extension = dot > lower.lastIndexOf("/") ? lower.slice(dot) : "";
    if (extension === setlistExtension) {
      let text: string;
      try {
        text = await library.read(file.path);
      } catch {
        continue;
      }
      if (isSetlist(text)) {
        try {
          parseSetlist(text);
          setlists.push(file.path);
        } catch {
          continue;
        }
      } else {
        try {
          arrangements.push({
            path: file.path,
            arrangement: parseArrangement(text),
          });
        } catch {
          continue;
        }
      }
      continue;
    }
    const potentialSong =
      songFormat(file.path) !== undefined ||
      extension === xmlExtension ||
      isExtensionless(file.path);
    if (!potentialSong) continue;
    const text = await library.read(file.path);
    if (!songFormat(file.path, text)) continue;
    try {
      const summary = extractSongMetadata(file.path, text);
      songs.push(summary);
      songsByPath.set(file.path, summary);
    } catch {
      continue;
    }
  }

  // Resolve each arrangement within the scanned library: memoize reads and
  // use the file list for the same-name sibling fallback. `lib://` links to
  // other libraries cannot resolve here, so such arrangements are neither
  // grouped nor indexed independently.
  const readCache = new Map<string, string>();
  const scanIo: ArrangementResolverIO = {
    async read(_library, path) {
      const cached = readCache.get(path);
      if (cached !== undefined) return cached;
      const text = await library.read(path);
      readCache.set(path, text);
      return text;
    },
    async list() {
      return library.files.map((file) => file.path);
    },
  };

  const arrangementEntries: ArrangementScanEntry[] = [];
  // Same-stem arrangements group first: they are the default arrangement of
  // their leaf song, so independent/titled variants do not steal grouping.
  const orderedArrangements = [...arrangements].sort((left, right) => {
    const score = (path: string) => {
      const parts = splitDirAndStem(path);
      return songs.some(
        (song) =>
          splitDirAndStem(song.path).dir === parts.dir &&
          splitDirAndStem(song.path).stem.toLowerCase() ===
            parts.stem.toLowerCase(),
      )
        ? 0
        : 1;
    };
    return score(left.path) - score(right.path);
  });
  for (const { path: arrangementPath, arrangement } of orderedArrangements) {
    const resolution = await resolveArrangement(
      { library: "", path: arrangementPath },
      undefined,
      scanIo,
    );
    const resolved = resolution.ok ? resolution.value : undefined;

    // Grouping: attach the arrangement to its leaf song so opening the leaf
    // directly benefits from its tracks, whether the arrangement is titled
    // or not.
    let target: SongSummary | undefined;
    if (resolved?.song.kind === "file") {
      target = songsByPath.get(resolved.song.ref.path);
    }
    if (!target && !arrangement.extends) {
      const arrParts = splitDirAndStem(arrangementPath);
      const sameDirSongs = songs.filter(
        (song) => splitDirAndStem(song.path).dir === arrParts.dir,
      );
      target =
        sameDirSongs.find(
          (song) =>
            splitDirAndStem(song.path).stem.toLowerCase() ===
            arrParts.stem.toLowerCase(),
        ) ?? (sameDirSongs.length === 1 ? sameDirSongs[0] : undefined);
    }
    if (target && !target.arrangementPath) {
      target.arrangementPath = arrangementPath;
      const tracks = resolved?.effective.tracks ?? arrangement.tracks;
      if (tracks?.length) {
        target.trackCount = tracks.length;
      }
    }

    // Arrangements with their own title are independent entries.
    if (!resolved || !resolved.effective.title?.trim()) continue;
    let songText: string | undefined;
    let songPath: string | undefined;
    let songFormatOverride: SongFormat | undefined;
    if (resolved.song.kind === "inline") {
      songText = resolved.song.content;
      songFormatOverride = resolved.song.type;
    } else {
      songPath = resolved.song.ref.path;
      songText = resolved.song.content;
    }
    let artist: string | undefined;
    let key = resolved.effective.key?.trim() || undefined;
    try {
      const metadata = chordProMetadata(
        parseSong(songPath ?? arrangementPath, songText, songFormatOverride),
      );
      artist = metadata.artist?.trim() || undefined;
      if (!key) key = metadata.key?.trim() || undefined;
    } catch {
      // Keep the entry even when the song content cannot be parsed.
    }
    arrangementEntries.push({
      path: arrangementPath,
      title: resolved.effective.title.trim(),
      ...(artist ? { artist } : {}),
      ...(key ? { key } : {}),
      ...(songPath ? { songPath } : {}),
      ...(resolved.effective.tracks?.length
        ? { trackCount: resolved.effective.tracks.length }
        : {}),
    });
  }

  return {
    songs,
    setlists,
    ...(arrangementEntries.length ? { arrangements: arrangementEntries } : {}),
  };
}

/* .musicociel arrangement resolution ---------------------------------------- */

export type MusicocielKind = "setlist" | "arrangement" | "unknown";

/** Strict content classification of a `.musicociel` file. */
export function classifyMusicociel(text: string): MusicocielKind {
  if (isSetlist(text)) {
    try {
      parseSetlist(text);
      return "setlist";
    } catch {
      return "unknown";
    }
  }
  try {
    parseArrangement(text);
    return "arrangement";
  } catch {
    return "unknown";
  }
}

export interface FileRef {
  library: string;
  path: string;
}

/** Maximum number of arrangement-to-arrangement `extends` links. */
export const ARRANGEMENT_MAX_DEPTH = 3;

export type ArrangementErrorCode =
  | "invalid-musicociel"
  | "missing-reference"
  | "unreadable-reference"
  | "unsupported-target"
  | "cycle"
  | "depth-exceeded"
  | "ambiguous-sibling"
  | "missing-leadsheet";

export interface ArrangementResolutionError {
  code: ArrangementErrorCode;
  ref?: FileRef;
  chain?: FileRef[];
  message?: string;
}

export interface ArrangementNode {
  ref: FileRef;
  arrangement: CoreArrangement;
}

export interface EffectiveArrangement {
  title?: string;
  key?: string;
  capo?: number;
  leadsheet?: CoreInlineLeadsheet;
  tracks?: CoreArrangementTrack[];
  markers?: CoreArrangementMarker[];
}

export type ResolvedSongSource =
  | { kind: "inline"; type: SongFormat; content: string; owner: FileRef }
  | { kind: "file"; ref: FileRef; content: string; implicit: boolean };

export interface ResolvedArrangement {
  root: FileRef;
  /** Arrangement chain, child first, terminal base last. */
  chain: ArrangementNode[];
  effective: EffectiveArrangement;
  /** Which arrangement file each inherited field came from. */
  fieldSources: Partial<
    Record<
      "title" | "key" | "capo" | "leadsheet" | "tracks" | "markers",
      FileRef
    >
  >;
  song: ResolvedSongSource;
  title?: string;
  key?: string;
  capo?: number;
}

export type ArrangementResolution =
  | { ok: true; value: ResolvedArrangement }
  | { ok: false; error: ArrangementResolutionError };

export interface ArrangementResolverIO {
  read(library: string, path: string): Promise<string>;
  /** Needed for the same-name sibling fallback; without it that step fails. */
  list?(library: string): Promise<string[]>;
}

function refKey(ref: FileRef): string {
  return `${ref.library}\0${ref.path}`;
}

function errorResolution(
  code: ArrangementErrorCode,
  extra?: Partial<ArrangementResolutionError>,
): ArrangementResolution {
  return { ok: false, error: { code, ...extra } };
}

function isMissingError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /not found|404|enoent/iu.test(message);
}

async function readRef(
  io: ArrangementResolverIO,
  ref: FileRef,
): Promise<{ text: string } | { error: ArrangementResolutionError }> {
  try {
    return { text: await io.read(ref.library, ref.path) };
  } catch (cause) {
    return {
      error: {
        code: isMissingError(cause)
          ? "missing-reference"
          : "unreadable-reference",
        ref,
        message: cause instanceof Error ? cause.message : String(cause),
      },
    };
  }
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash) : "";
}

function stemOf(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Resolves a `.musicociel` song arrangement to its effective song content,
 * following `extends` links (relative or `lib://`) up to
 * ARRANGEMENT_MAX_DEPTH arrangement-to-arrangement hops, rejecting cycles,
 * then inline `leadsheet`, then the same-name sibling song of the terminal
 * arrangement. Field-level inheritance: the nearest explicit field walking
 * from child to base wins; collections are inherited or replaced as a whole.
 */
export async function resolveArrangement(
  root: FileRef,
  rootText: string | undefined,
  io: ArrangementResolverIO,
): Promise<ArrangementResolution> {
  let text = rootText;
  if (text === undefined) {
    const result = await readRef(io, root);
    if ("error" in result) return { ok: false, error: result.error };
    text = result.text;
  }
  const chain: ArrangementNode[] = [];
  const visited = new Set<string>();
  let leafFile: { ref: FileRef; content: string } | undefined;

  let currentRef = root;
  let currentText = text;
  for (;;) {
    let arrangement: CoreArrangement;
    try {
      arrangement = parseArrangement(currentText);
    } catch (cause) {
      return errorResolution("invalid-musicociel", {
        ref: currentRef,
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
    if (visited.has(refKey(currentRef))) {
      return errorResolution("cycle", {
        chain: [...chain.map((node) => node.ref), currentRef],
      });
    }
    visited.add(refKey(currentRef));
    chain.push({ ref: currentRef, arrangement });

    const reference = arrangement.extends;
    if (!reference) break;

    let target: FileRef;
    try {
      target = resolveSetlistReference(
        currentRef.library,
        currentRef.path,
        reference,
      );
    } catch (cause) {
      return errorResolution("invalid-musicociel", {
        ref: currentRef,
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
    if (visited.has(refKey(target))) {
      return errorResolution("cycle", {
        chain: [...chain.map((node) => node.ref), target],
      });
    }

    const read = await readRef(io, target);
    if ("error" in read) return { ok: false, error: read.error };

    if (!/\.musicociel$/iu.test(target.path)) {
      if (!songFormat(target.path, read.text)) {
        return errorResolution("unsupported-target", { ref: target });
      }
      leafFile = { ref: target, content: read.text };
      break;
    }
    if (isSetlist(read.text)) {
      return errorResolution("unsupported-target", { ref: target });
    }
    if (chain.length > ARRANGEMENT_MAX_DEPTH) {
      return errorResolution("depth-exceeded", {
        chain: [...chain.map((node) => node.ref), target],
      });
    }
    currentRef = target;
    currentText = read.text;
  }

  // Field-level inheritance: nearest explicit value walking child → base.
  const effective: EffectiveArrangement = {};
  const fieldSources: ResolvedArrangement["fieldSources"] = {};
  const inheritedFields = [
    "title",
    "key",
    "capo",
    "leadsheet",
    "tracks",
    "markers",
  ] as const;
  for (const field of inheritedFields) {
    for (const node of chain) {
      const value = node.arrangement[field];
      if (value !== undefined) {
        (effective as Record<string, unknown>)[field] = value;
        fieldSources[field] = node.ref;
        break;
      }
    }
  }

  // Song content: inline leadsheet first, then the leaf file target of
  // `extends`, then the same-name sibling of the terminal arrangement.
  let song: ResolvedSongSource | undefined;
  if (effective.leadsheet) {
    song = {
      kind: "inline",
      type: effective.leadsheet.type,
      content: effective.leadsheet.content,
      owner: fieldSources.leadsheet ?? root,
    };
  } else if (leafFile) {
    song = {
      kind: "file",
      ref: leafFile.ref,
      content: leafFile.content,
      implicit: false,
    };
  } else {
    const terminal = chain.at(-1)!;
    if (!io.list) {
      return errorResolution("missing-leadsheet", { ref: terminal.ref });
    }
    let paths: string[];
    try {
      paths = await io.list(terminal.ref.library);
    } catch (cause) {
      return errorResolution("missing-leadsheet", {
        ref: terminal.ref,
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
    const dir = dirOf(terminal.ref.path);
    const stem = stemOf(terminal.ref.path).toLowerCase();
    const candidates = paths.filter(
      (candidate) =>
        dirOf(candidate) === dir &&
        stemOf(candidate).toLowerCase() === stem &&
        !/\.musicociel$/iu.test(candidate),
    );
    const valid: Array<{ path: string; content: string }> = [];
    for (const candidate of candidates) {
      try {
        const content = await io.read(terminal.ref.library, candidate);
        if (songFormat(candidate, content))
          valid.push({ path: candidate, content });
      } catch {
        // Unreadable siblings are not valid song candidates.
      }
    }
    if (valid.length > 1) {
      return errorResolution("ambiguous-sibling", { ref: terminal.ref });
    }
    if (valid.length === 0) {
      return errorResolution("missing-leadsheet", { ref: terminal.ref });
    }
    song = {
      kind: "file",
      ref: { library: terminal.ref.library, path: valid[0]!.path },
      content: valid[0]!.content,
      implicit: true,
    };
  }

  return {
    ok: true,
    value: {
      root,
      chain,
      effective,
      fieldSources,
      song,
      ...(effective.title !== undefined ? { title: effective.title } : {}),
      ...(effective.key !== undefined ? { key: effective.key } : {}),
      ...(effective.capo !== undefined ? { capo: effective.capo } : {}),
    },
  };
}
