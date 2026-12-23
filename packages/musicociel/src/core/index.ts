import {
  parse as parseChordPro,
  metadata as chordProMetadata,
} from "@musicociel/chordpro";
import { parseSetlist } from "@musicociel/format";

const songExtensions = new Set([
  ".cho",
  ".crd",
  ".chopro",
  ".chordpro",
  ".pro",
]);
const setlistExtension = ".musicociel";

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

export function hasRecognizedSongExtension(path: string): boolean {
  const lower = path.toLowerCase();
  return songExtensions.has(lower.slice(lower.lastIndexOf(".")));
}

export function extractSongMetadata(path: string, text: string): SongSummary {
  const metadata = chordProMetadata(parseChordPro(text));
  const name = path.split("/").pop() ?? path;
  const fallback = name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
  return {
    path,
    title:
      typeof metadata.title === "string" && metadata.title.trim()
        ? metadata.title
        : fallback,
    ...(typeof metadata.artist === "string" ? { artist: metadata.artist } : {}),
    ...(typeof metadata.key === "string" ? { key: metadata.key } : {}),
  };
}

export async function scanLibrary(
  library: LibraryScanSource,
): Promise<LibraryScan> {
  const songs: SongSummary[] = [];
  const setlists: string[] = [];
  for (const file of library.files) {
    const lower = file.path.toLowerCase();
    const extension = lower.slice(lower.lastIndexOf("."));
    if (hasRecognizedSongExtension(file.path)) {
      songs.push(extractSongMetadata(file.path, await library.read(file.path)));
    } else if (extension === setlistExtension) {
      try {
        parseSetlist(await library.read(file.path));
        setlists.push(file.path);
      } catch {
        continue;
      }
    }
  }
  return { songs, setlists };
}
