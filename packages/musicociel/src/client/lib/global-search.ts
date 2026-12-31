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
  contentHash: string;
  title: string;
  artist?: string;
  key?: string;
  firstLyricLine: string;
  searchTitle: string;
  searchArtist: string;
  searchPath: string;
  searchLyrics: string;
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

function normalizePathForSearch(path: string): string {
  return normalizeSearch(`${path} ${path.split("/").at(-1) ?? ""}`);
}

export function extractGlobalSearchSong(
  library: string,
  path: string,
  commit: string,
  contentHash: string,
  text: string,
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
  const title = details.title?.trim() || songTitleFromPath(path);
  const artist = details.artist?.trim();
  return {
    library,
    path,
    commit,
    contentHash,
    title,
    ...(artist ? { artist } : {}),
    ...(details.key?.trim() ? { key: details.key.trim() } : {}),
    firstLyricLine: lyricLines[0] ?? "",
    searchTitle: normalizeSearch(title),
    searchArtist: normalizeSearch(artist ?? ""),
    searchPath: normalizePathForSearch(path),
    searchLyrics: normalizeSearch(lyricLines.join(" ")),
  };
}

export function globalSearchQueryMatchesLyrics(
  song: GlobalSearchSong,
  query: string,
): boolean {
  return normalizeSearch(query)
    .split(/\s+/u)
    .filter(Boolean)
    .some((term) => song.searchLyrics.includes(term));
}

function globalSearchTermRank(song: GlobalSearchSong, term: string): number {
  if (song.searchTitle.includes(term)) return 0;
  if (song.searchArtist.includes(term)) return 1;
  if (song.searchPath.includes(term)) return 2;
  return song.searchLyrics.includes(term) ? 3 : 4;
}

export function searchGlobalSongs(
  songs: GlobalSearchSong[],
  query: string,
): GlobalSearchSong[] {
  const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  if (!terms.length) return songs;
  const ranked: Array<{
    song: GlobalSearchSong;
    index: number;
    score: number;
  }> = [];
  for (let index = 0; index < songs.length; index += 1) {
    const song = songs[index]!;
    let score = 0;
    let matches = true;
    for (const term of terms) {
      const rank = globalSearchTermRank(song, term);
      if (rank === 4) {
        matches = false;
        break;
      }
      score = Math.max(score, rank);
    }
    if (matches) ranked.push({ song, index, score });
  }
  return ranked
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map(({ song }) => song);
}

export interface GlobalSearchSetlist {
  library: string;
  path: string;
  title: string;
  searchText: string;
}

export function makeGlobalSearchSetlist(
  library: string,
  path: string,
  title: string,
): GlobalSearchSetlist {
  return {
    library,
    path,
    title,
    searchText: normalizeSearch(`${title} ${path}`),
  };
}

export function searchGlobalSetlists(
  setlists: GlobalSearchSetlist[],
  query: string,
): GlobalSearchSetlist[] {
  const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  return setlists.filter((setlist) =>
    terms.every((term) => setlist.searchText.includes(term)),
  );
}
