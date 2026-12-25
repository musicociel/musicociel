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
    .toLocaleLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b\u02bc\u02b9\u2032`\u00b4]/gu, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033]/gu, '"')
    .replace(/[\u2010-\u2015\u2212]/gu, "-")
    .replace(/œ/gu, "oe")
    .replace(/æ/gu, "ae")
    .replace(/ß/gu, "ss");
}

export function searchTerms(query: string): string[] {
  return normalizeSearch(query).split(/\s+/u).filter(Boolean);
}

export function matchesSearchTerms(
  values: readonly string[],
  terms: readonly string[],
): boolean {
  const normalized = values.map(normalizeSearch);
  return terms.every((term) =>
    normalized.some((value) => value.includes(term)),
  );
}

export function searchSongs<T extends SearchableSong>(
  songs: T[],
  query: string,
): T[] {
  const terms = searchTerms(query);
  if (!terms.length) return songs;
  return songs.filter((song) =>
    matchesSearchTerms([song.title, song.artist ?? ""], terms),
  );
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
