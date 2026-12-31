import { abcToChordPro } from "@musicociel/abc";
import { nwctxtToAbc } from "@musicociel/nwctxt";
import {
  parse as parseChordPro,
  metadata as chordProMetadata,
} from "@musicociel/chordpro";
import {
  parseArrangement,
  parseSetlist,
  resolveReference,
} from "@musicociel/format";
import { parse as parseOpenSong, toChordPro } from "@musicociel/opensong";
import { parse as parseNwctxtSong } from "nwctxt/parser";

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

export interface SongMetadataField {
  name: string;
  value: string;
}

function addMetadataField(
  fields: Map<string, string>,
  name: string,
  value: unknown,
) {
  if (value === undefined || value === null) return;
  const text = String(value).trim();
  if (!text) return;
  const existing = fields.get(name);
  if (existing === undefined) {
    fields.set(name, text);
    return;
  }
  if (!existing.split("\n").includes(text))
    fields.set(name, `${existing}\n${text}`);
}

const abcMetadataNames: Record<string, string> = {
  A: "area",
  B: "book",
  C: "artist",
  D: "discography",
  F: "file",
  G: "group",
  H: "history",
  K: "key",
  M: "time",
  N: "notes",
  O: "origin",
  Q: "tempo",
  R: "rhythm",
  T: "title",
  Z: "transcription",
};

function addAbcMetadataFields(fields: Map<string, string>, source: string) {
  let seenTune = false;
  for (const line of source.replace(/\r\n|\r/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^X:/u.test(trimmed) && seenTune) break;
    const match = /^([A-Za-z]):\s*([\s\S]*)$/u.exec(trimmed);
    if (!match) continue;
    if (match[1] === "X") {
      seenTune = true;
      continue;
    }
    const name = abcMetadataNames[match[1]!];
    if (!name) continue;
    const value = match[2]!.replace(/\s%.*$/u, "").trim();
    if (name === "tempo") {
      const tempo = /=\s*(\d+(?:\.\d+)?)/u.exec(value)?.[1];
      if (tempo) {
        addMetadataField(fields, name, tempo);
        continue;
      }
    }
    addMetadataField(fields, name, value);
  }
}

function addOpenSongMetadataFields(
  fields: Map<string, string>,
  song: ReturnType<typeof parseOpenSong>,
) {
  const values: Array<[string, unknown]> = [
    ["title", song.title],
    ["subtitle", song.aka],
    ["artist", song.author],
    ["copyright", song.copyright],
    ["ccli", song.ccli],
    ["key", song.key],
    ["capo", song.capo],
    ["tempo", song.tempo],
    ["time", song.timesig],
    ["hymnNumber", song.hymn_number],
    ["keyLine", song.key_line],
    ["user1", song.user1],
    ["user2", song.user2],
    ["user3", song.user3],
  ];
  for (const [name, value] of values) addMetadataField(fields, name, value);
}

function addNwctxtMetadataFields(fields: Map<string, string>, text: string) {
  const parsed = parseNwctxtSong(text) as {
    properties?: { SongInfo?: Record<string, unknown> };
  };
  const songInfo = parsed.properties?.SongInfo ?? {};
  addMetadataField(fields, "title", songInfo.Title);
  addMetadataField(fields, "artist", songInfo.Author);
  addMetadataField(fields, "lyricist", songInfo.Lyricist);
  addMetadataField(fields, "copyright", songInfo.Copyright1);
  addMetadataField(fields, "copyright", songInfo.Copyright2);
  addMetadataField(fields, "comments", songInfo.Comments);
  for (const [name, value] of Object.entries(songInfo)) {
    if (
      [
        "Title",
        "Author",
        "Lyricist",
        "Copyright1",
        "Copyright2",
        "Comments",
      ].includes(name)
    )
      continue;
    addMetadataField(fields, name, value);
  }
}

/** Extracts metadata from the original source format, preserving fields lost
 * by normalization to ChordPro. */
export function extractSongMetadataFields(
  path: string,
  text: string,
  explicitFormat?: SongFormat,
): SongMetadataField[] {
  const fields = new Map<string, string>();
  const format = explicitFormat ?? songFormat(path, text);
  try {
    if (format === "chordpro") {
      for (const [name, value] of Object.entries(
        chordProMetadata(parseChordPro(text)),
      ))
        addMetadataField(fields, name, value);
    } else if (format === "opensong") {
      addOpenSongMetadataFields(fields, parseOpenSong(text));
    } else if (format === "nwctxt") {
      addNwctxtMetadataFields(fields, text);
    }
    const abcSource = abcSourceForSong(text, format);
    if (abcSource !== undefined) addAbcMetadataFields(fields, abcSource);
    if (!fields.size) {
      for (const [name, value] of Object.entries(
        chordProMetadata(parseSong(path, text, format)),
      ))
        addMetadataField(fields, name, value);
    }
  } catch {
    // Invalid songs still get a filename-derived title below.
  }
  if (!fields.has("title"))
    addMetadataField(fields, "title", songTitleFromPath(path));
  return [...fields.entries()].map(([name, value]) => ({ name, value }));
}

function splitDirAndStem(path: string): { dir: string; stem: string } {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return { dir, stem };
}

export function arrangementTargetPath(
  arrangementPath: string,
  arrangement: LibraryArrangementInspection,
  songPaths: readonly string[],
): string | undefined {
  if (arrangement.leadsheet) {
    try {
      const resolved = resolveReference(arrangementPath, arrangement.leadsheet);
      return songPaths.includes(resolved) ? resolved : undefined;
    } catch {
      return undefined;
    }
  }
  const arrParts = splitDirAndStem(arrangementPath);
  const partsByPath = new Map(
    songPaths.map((path) => [path, splitDirAndStem(path)] as const),
  );
  const exact = songPaths.find((path) => {
    const parts = partsByPath.get(path)!;
    return (
      parts.dir === arrParts.dir &&
      parts.stem.toLowerCase() === arrParts.stem.toLowerCase()
    );
  });
  if (exact) return exact;
  const sameDir = songPaths.filter(
    (path) => partsByPath.get(path)!.dir === arrParts.dir,
  );
  return sameDir.length === 1 ? sameDir[0] : undefined;
}

export type LibraryArrangementInspection = {
  leadsheet?: string;
  tracks?: unknown[];
};

export type LibraryFileInspection =
  | { type: "song" }
  | { type: "setlist"; title: string }
  | { type: "arrangement"; arrangement: LibraryArrangementInspection }
  | { type: "other" };

export function isIndexableLibraryPath(path: string): boolean {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const extension = dot > lower.lastIndexOf("/") ? lower.slice(dot) : "";
  return (
    extension === setlistExtension ||
    songFormat(path) !== undefined ||
    extension === xmlExtension ||
    isExtensionless(path)
  );
}

export function inspectLibraryFile(
  path: string,
  text: string,
): LibraryFileInspection {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const extension = dot > lower.lastIndexOf("/") ? lower.slice(dot) : "";
  if (extension === setlistExtension) {
    try {
      const setlist = parseSetlist(text);
      return { type: "setlist", title: setlist.title };
    } catch {
      // Not a setlist: arrangements use the same extension.
    }
    try {
      return { type: "arrangement", arrangement: parseArrangement(text) };
    } catch {
      return { type: "other" };
    }
  }
  return isIndexableLibraryPath(path) && songFormat(path, text)
    ? { type: "song" }
    : { type: "other" };
}

export async function scanLibrary(
  library: LibraryScanSource,
): Promise<LibraryScan> {
  const songs: SongSummary[] = [];
  const songsByPath = new Map<string, SongSummary>();
  const setlists: string[] = [];
  const arrangements: Array<{
    path: string;
    arrangement: LibraryArrangementInspection;
  }> = [];

  for (const file of library.files) {
    if (!isIndexableLibraryPath(file.path)) continue;
    let text: string;
    try {
      text = await library.read(file.path);
    } catch {
      continue;
    }
    const inspected = inspectLibraryFile(file.path, text);
    if (inspected.type === "setlist") {
      setlists.push(file.path);
    } else if (inspected.type === "arrangement") {
      arrangements.push({
        path: file.path,
        arrangement: inspected.arrangement,
      });
    } else if (inspected.type === "song") {
      try {
        const summary = extractSongMetadata(file.path, text);
        songs.push(summary);
        songsByPath.set(file.path, summary);
      } catch {
        continue;
      }
    }
  }

  for (const { path: arrangementPath, arrangement } of arrangements) {
    const targetPath = arrangementTargetPath(
      arrangementPath,
      arrangement,
      songs.map((song) => song.path),
    );
    const target = targetPath ? songsByPath.get(targetPath) : undefined;
    if (target && !target.arrangementPath) {
      target.arrangementPath = arrangementPath;
      if (arrangement.tracks?.length) {
        target.trackCount = arrangement.tracks.length;
      }
    }
  }

  return { songs, setlists };
}
