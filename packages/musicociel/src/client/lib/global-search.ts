import {
  countAbcVoices,
  extractAbcLeadsheet,
  extractAbcLyrics,
} from "@musicociel/abc";
import { validChordName } from "@musicociel/chords";
import {
  metadata,
  sectionLines,
  sections,
  transposeGridLine,
} from "@musicociel/chordpro";
import {
  abcSourceForSong,
  parseSong,
  songFormat,
  songTitleFromPath,
  type SongFormat,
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
  format?: SongFormat;
  hasLyrics?: true;
  hasChords?: true;
  hasScore?: true;
  scoreVoiceCount?: number;
  firstLyricLine: string;
  searchTitle: string;
  searchArtist: string;
  searchPath: string;
  searchLyrics: string;
}

export const GLOBAL_SEARCH_VOICE_COUNT_OPTIONS = ["1", "2", "3", "4+"] as const;
export type GlobalSearchVoiceCountFilter =
  (typeof GLOBAL_SEARCH_VOICE_COUNT_OPTIONS)[number];

export interface GlobalSearchFilters {
  requireScore?: boolean;
  requireLyrics?: boolean;
  requireChords?: boolean;
  voiceCounts?: GlobalSearchVoiceCountFilter[];
  libraries?: string[];
}

function selectedLibrarySet(
  filters: GlobalSearchFilters,
): ReadonlySet<string> | undefined {
  return filters.libraries?.length ? new Set(filters.libraries) : undefined;
}

function globalSearchVoiceCountMatches(
  voiceCount: number | undefined,
  selection: readonly GlobalSearchVoiceCountFilter[],
): boolean {
  if (!selection.length) return true;
  if (voiceCount === undefined) return false;
  return selection.some((option) =>
    option === "4+" ? voiceCount >= 4 : voiceCount === Number(option),
  );
}

function songMatchesFilters(
  song: GlobalSearchSong,
  filters: GlobalSearchFilters,
  libraries: ReadonlySet<string> | undefined,
): boolean {
  if (libraries && !libraries.has(song.library)) return false;
  if (filters.requireScore && !song.hasScore) return false;
  if (filters.requireLyrics && !song.hasLyrics) return false;
  if (filters.requireChords && !song.hasChords) return false;
  return globalSearchVoiceCountMatches(
    song.scoreVoiceCount,
    filters.voiceCounts ?? [],
  );
}

export function globalSearchActiveFilterCount(
  filters: GlobalSearchFilters,
): number {
  return (
    (filters.requireScore ? 1 : 0) +
    (filters.requireLyrics ? 1 : 0) +
    (filters.requireChords ? 1 : 0) +
    (filters.voiceCounts?.length ? 1 : 0) +
    (filters.libraries?.length ? 1 : 0)
  );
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

function abcSourceHasChords(source: string): boolean {
  try {
    return extractAbcLeadsheet(source).some((line) =>
      line.segments.some((segment) => segment.chord),
    );
  } catch {
    return false;
  }
}

function gridLineHasChord(raw: string): boolean {
  let found = false;
  transposeGridLine(raw, (token) => {
    if (validChordName(token)) found = true;
    return token;
  });
  return found;
}

export function extractGlobalSearchSong(
  library: string,
  path: string,
  commit: string,
  contentHash: string,
  text: string,
): GlobalSearchSong {
  const format = songFormat(path, text);
  let abcSource: string | undefined;
  try {
    abcSource = abcSourceForSong(text, format);
  } catch {
    abcSource = undefined;
  }
  let details: ReturnType<typeof metadata> = {};
  let lyricLines: string[] = [];
  let hasChords = false;
  try {
    const song = parseSong(path, text, format);
    details = metadata(song);
    const songSections = sections(song);
    const nonLyricLines = new Set(
      songSections
        .filter((section) => section.type === "grid" || section.type === "tab")
        .flatMap((section) => sectionLines(song, section)),
    );
    const abcHasChords =
      abcSource !== undefined
        ? abcSourceHasChords(abcSource)
        : songSections.some(
            (section) =>
              section.type === "abc" &&
              abcSourceHasChords(
                sectionLines(song, section)
                  .map((line) => line.raw)
                  .join("\n"),
              ),
          );
    hasChords =
      song.lines.some((line) =>
        line.segments?.some((segment) => segment.chord),
      ) ||
      abcHasChords ||
      songSections.some(
        (section) =>
          section.type === "grid" &&
          sectionLines(song, section).some((line) =>
            gridLineHasChord(line.raw),
          ),
      );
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
    hasChords = false;
  }
  const title = details.title?.trim() || songTitleFromPath(path);
  const artist = details.artist?.trim();
  const scoreVoiceCount =
    abcSource !== undefined ? countAbcVoices(abcSource) : undefined;
  return {
    library,
    path,
    commit,
    contentHash,
    title,
    ...(artist ? { artist } : {}),
    ...(details.key?.trim() ? { key: details.key.trim() } : {}),
    ...(format ? { format } : {}),
    ...(lyricLines.length ? { hasLyrics: true as const } : {}),
    ...(hasChords ? { hasChords: true as const } : {}),
    ...(abcSource !== undefined ? { hasScore: true as const } : {}),
    ...(scoreVoiceCount !== undefined ? { scoreVoiceCount } : {}),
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
  filters: GlobalSearchFilters = {},
): GlobalSearchSong[] {
  const libraries = selectedLibrarySet(filters);
  const filteredSongs = songs.filter((song) =>
    songMatchesFilters(song, filters, libraries),
  );
  const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  if (!terms.length) return filteredSongs;
  const ranked: Array<{
    song: GlobalSearchSong;
    index: number;
    score: number;
  }> = [];
  for (let index = 0; index < filteredSongs.length; index += 1) {
    const song = filteredSongs[index]!;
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
  filters: GlobalSearchFilters = {},
): GlobalSearchSetlist[] {
  const libraries = selectedLibrarySet(filters);
  const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  return setlists.filter(
    (setlist) =>
      (!libraries || libraries.has(setlist.library)) &&
      terms.every((term) => setlist.searchText.includes(term)),
  );
}
