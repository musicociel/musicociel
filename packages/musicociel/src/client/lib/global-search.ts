import { extractAbcLyrics } from "@musicociel/abc";
import { metadata, sectionLines, sections } from "@musicociel/chordpro";
import {
  abcSourceForSong,
  parseSong,
  songFormat,
  songTitleFromPath,
} from "../../core/index.js";
import { normalizeSearch } from "./search.js";

export const GLOBAL_SEARCH_PAGE_SIZE = 50;

export function globalSearchActionsEnabled(
  indexLoaded: boolean,
  sessionPlanLoaded: boolean,
): boolean {
  return indexLoaded && sessionPlanLoaded;
}

export interface GlobalSearchSong {
  library: string;
  path: string;
  commit: string;
  bytes: Uint8Array;
  source: string;
  title: string;
  artist?: string;
  key?: string;
  firstLyricLine: string;
  lyrics: string;
}

export function globalSearchResultPage<T>(
  results: readonly T[],
  visibleCount: number,
): T[] {
  return results.slice(0, visibleCount);
}

export function nextGlobalSearchResultLimit(current: number): number {
  return current + GLOBAL_SEARCH_PAGE_SIZE;
}

export function extractGlobalSearchSong(
  library: string,
  path: string,
  commit: string,
  text: string,
  bytes = new TextEncoder().encode(text),
): GlobalSearchSong {
  let details: ReturnType<typeof metadata> = {};
  let lyricLines: string[] = [];
  try {
    const song = parseSong(path, text);
    details = metadata(song);
    const nonLyricLines = new Set(
      sections(song)
        .filter((section) => section.type === "grid" || section.type === "tab")
        .flatMap((section) => sectionLines(song, section)),
    );
    const abcSource = abcSourceForSong(text, songFormat(path, text));
    lyricLines =
      abcSource !== undefined
        ? extractAbcLyrics(abcSource)
        : song.lines
            .filter(
              (line) => line.type === "lyrics" && !nonLyricLines.has(line),
            )
            .map((line) =>
              (line.segments ?? [])
                .map((segment) => segment.lyrics)
                .join("")
                .trim(),
            )
            .filter(Boolean);
  } catch {
    details = {};
    lyricLines = [];
  }
  return {
    library,
    path,
    commit,
    bytes: new Uint8Array(bytes),
    source: text,
    title: details.title?.trim() || songTitleFromPath(path),
    ...(details.artist?.trim() ? { artist: details.artist.trim() } : {}),
    ...(details.key?.trim() ? { key: details.key.trim() } : {}),
    firstLyricLine: lyricLines[0] ?? "",
    lyrics: lyricLines.join(" "),
  };
}

export function globalSearchQueryMatchesLyrics(
  song: GlobalSearchSong,
  query: string,
): boolean {
  const lyrics = normalizeSearch(song.lyrics);
  return normalizeSearch(query)
    .split(/\s+/u)
    .filter(Boolean)
    .some((term) => lyrics.includes(term));
}

export function searchGlobalSongs(
  songs: GlobalSearchSong[],
  query: string,
): GlobalSearchSong[] {
  const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  if (!terms.length) return songs;
  const ranked = songs.flatMap((song, index) => {
    const fields = [
      normalizeSearch(song.title),
      normalizeSearch(song.artist ?? ""),
      normalizeSearch(`${song.path} ${song.path.split("/").at(-1) ?? ""}`),
      normalizeSearch(song.lyrics),
    ];
    if (!terms.every((term) => fields.some((field) => field.includes(term))))
      return [];
    const score = Math.max(
      ...terms.map((term) => {
        const rank = fields.findIndex((field) => field.includes(term));
        return rank < 0 ? fields.length : rank;
      }),
    );
    return [{ song, index, score }];
  });
  return ranked
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map(({ song }) => song);
}

export interface GlobalSearchSetlist {
  library: string;
  path: string;
  title: string;
}

export function searchGlobalSetlists(
  setlists: GlobalSearchSetlist[],
  query: string,
): GlobalSearchSetlist[] {
  const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  return setlists.filter((setlist) => {
    const haystack = normalizeSearch(`${setlist.title} ${setlist.path}`);
    return terms.every((term) => haystack.includes(term));
  });
}
