import { abcToChordPro } from "@musicociel/abc";
import { nwctxtToAbc } from "@musicociel/nwctxt";
import {
  parse as parseChordPro,
  metadata as chordProMetadata,
} from "@musicociel/chordpro";
import {
  isSetlist,
  parseArrangement,
  parseSetlist,
  resolveReference,
  type Arrangement,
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
const abcExtension = ".abc";
const nwctxtExtension = ".nwctxt";
const setlistExtension = ".musicociel";

export type SongFormat = "chordpro" | "opensong" | "abc" | "nwctxt";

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

export interface LibraryScan {
  songs: SongSummary[];
  setlists: string[];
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
  if (extension === abcExtension) return "abc";
  if (extension === nwctxtExtension) return "nwctxt";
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

export function abcSourceForSong(
  text: string,
  format: SongFormat | undefined,
): string | undefined {
  if (format === "abc") return text;
  if (format === "nwctxt") return nwctxtToAbc(text);
  return undefined;
}

export function parseSong(
  path: string,
  text: string,
  format: SongFormat | undefined = songFormat(path, text),
): CoreSong {
  if (format === "opensong") return toChordPro(parseOpenSong(text));
  const abcSource = abcSourceForSong(text, format);
  if (abcSource !== undefined) return parseChordPro(abcToChordPro(abcSource));
  return parseChordPro(text);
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
  const arrangements: Array<{ path: string; arrangement: Arrangement }> = [];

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

  for (const { path: arrangementPath, arrangement } of arrangements) {
    let target: SongSummary | undefined;
    if (arrangement.leadsheet) {
      try {
        const resolved = resolveReference(
          arrangementPath,
          arrangement.leadsheet,
        );
        target = songsByPath.get(resolved);
      } catch {
        target = undefined;
      }
    } else {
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
      if (arrangement.tracks?.length) {
        target.trackCount = arrangement.tracks.length;
      }
    }
  }

  return { songs, setlists };
}
