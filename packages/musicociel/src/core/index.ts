import {
  parse as parseChordPro,
  metadata as chordProMetadata,
} from "@musicociel/chordpro";
import { parseSetlist } from "@musicociel/format";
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
): { song: CoreSong; error?: never } | { song: CoreSong; error: unknown } {
  try {
    return { song: parseSong(path, text) };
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

export async function scanLibrary(
  library: LibraryScanSource,
): Promise<LibraryScan> {
  const songs: SongSummary[] = [];
  const setlists: string[] = [];
  for (const file of library.files) {
    const lower = file.path.toLowerCase();
    const extension = lower.slice(lower.lastIndexOf("."));
    if (extension === setlistExtension) {
      try {
        parseSetlist(await library.read(file.path));
        setlists.push(file.path);
      } catch {
        continue;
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
      songs.push(extractSongMetadata(file.path, text));
    } catch {
      continue;
    }
  }
  return { songs, setlists };
}
