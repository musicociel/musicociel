export interface SearchableSong {
  title: string;
  artist?: string;
}

export interface LimitedSearchResult<T> {
  results: T[];
  remaining: number;
}

export function normalizeSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLocaleLowerCase();
}

export function searchSongs<T extends SearchableSong>(
  songs: T[],
  query: string,
): T[] {
  const terms = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  if (!terms.length) return songs;
  return songs.filter((song) => {
    const normalized = normalizeSearch(`${song.title} ${song.artist ?? ""}`);
    return terms.every((term) => normalized.includes(term));
  });
}

export function searchSongsLimited<T extends SearchableSong>(
  songs: T[],
  query: string,
  limit = 20,
): LimitedSearchResult<T> {
  const maximum = Math.max(0, Math.floor(limit));
  const matches = searchSongs(songs, query);
  return {
    results: matches.slice(0, maximum),
    remaining: Math.max(0, matches.length - maximum),
  };
}
