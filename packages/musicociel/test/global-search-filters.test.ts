import { describe, expect, it } from "vitest";
import {
  globalSearchActiveFilterCount,
  makeGlobalSearchSetlist,
  searchGlobalSetlists,
  searchGlobalSongs,
  type GlobalSearchSong,
} from "../src/client/lib/global-search.js";
import { normalizeGlobalSearchFilters } from "../src/client/lib/global-search-state.js";

function song(overrides: Partial<GlobalSearchSong>): GlobalSearchSong {
  const title = overrides.title ?? "Song";
  return {
    library: "main",
    path: `${title}.cho`,
    commit: "commit",
    contentHash: "hash",
    title,
    firstLyricLine: "",
    searchTitle: title.toLowerCase(),
    searchArtist: "",
    searchPath: title.toLowerCase(),
    searchLyrics: "",
    ...overrides,
  };
}

describe("global search filters", () => {
  const lyricsSong = song({ title: "Lyrics", hasLyrics: true });
  const chordsSong = song({ title: "Chords", hasChords: true });
  const oneVoice = song({
    title: "One voice",
    hasScore: true,
    scoreVoiceCount: 1,
  });
  const twoVoices = song({
    title: "Two voices",
    hasScore: true,
    scoreVoiceCount: 2,
  });
  const fiveVoices = song({
    title: "Five voices",
    hasScore: true,
    scoreVoiceCount: 5,
  });
  const otherLibrary = song({ title: "Other", library: "other" });
  const songs = [
    lyricsSong,
    chordsSong,
    oneVoice,
    twoVoices,
    fiveVoices,
    otherLibrary,
  ];

  it("filters independently by score, lyrics, and chords", () => {
    expect(searchGlobalSongs(songs, "", { requireLyrics: true })).toEqual([
      lyricsSong,
    ]);
    expect(searchGlobalSongs(songs, "", { requireChords: true })).toEqual([
      chordsSong,
    ]);
    expect(searchGlobalSongs(songs, "", { requireScore: true })).toEqual([
      oneVoice,
      twoVoices,
      fiveVoices,
    ]);
    expect(
      searchGlobalSongs(songs, "", {
        requireScore: true,
        requireLyrics: true,
      }),
    ).toEqual([]);
  });

  it("filters exact voice counts and four or more voices", () => {
    expect(searchGlobalSongs(songs, "", { voiceCounts: ["1"] })).toEqual([
      oneVoice,
    ]);
    expect(searchGlobalSongs(songs, "", { voiceCounts: ["2", "4+"] })).toEqual([
      twoVoices,
      fiveVoices,
    ]);
  });

  it("filters songs and setlists by selected libraries", () => {
    expect(searchGlobalSongs(songs, "", { libraries: ["other"] })).toEqual([
      otherLibrary,
    ]);
    const mainSetlist = makeGlobalSearchSetlist(
      "main",
      "set.musicociel",
      "Main",
    );
    const otherSetlist = makeGlobalSearchSetlist(
      "other",
      "set.musicociel",
      "Other",
    );
    expect(
      searchGlobalSetlists([mainSetlist, otherSetlist], "", {
        libraries: ["other"],
      }),
    ).toEqual([otherSetlist]);
  });

  it("keeps text ranking within filtered results", () => {
    const titleMatch = song({
      title: "Alpha voices",
      hasScore: true,
      scoreVoiceCount: 2,
    });
    const lyricMatch = song({
      ...titleMatch,
      title: "Beta",
      path: "beta.cho",
      searchTitle: "beta",
      searchLyrics: "alpha voices",
      firstLyricLine: "Alpha voices",
    });
    expect(
      searchGlobalSongs([lyricMatch, titleMatch], "alpha", {
        requireScore: true,
      }),
    ).toEqual([titleMatch, lyricMatch]);
  });

  it("counts active filter dimensions", () => {
    expect(globalSearchActiveFilterCount({})).toBe(0);
    expect(
      globalSearchActiveFilterCount({
        requireScore: true,
        requireLyrics: true,
        voiceCounts: ["1", "2"],
        libraries: ["main", "other"],
      }),
    ).toBe(4);
  });
});

describe("global search filter normalization", () => {
  it("keeps only valid values in canonical order", () => {
    expect(
      normalizeGlobalSearchFilters({
        requireScore: true,
        requireLyrics: false,
        voiceCounts: ["4+", "invalid", "1", "1"],
        libraries: ["main", "main", "", 3],
      }),
    ).toEqual({
      requireScore: true,
      voiceCounts: ["1", "4+"],
      libraries: ["main"],
    });
  });

  it("rejects malformed values", () => {
    expect(normalizeGlobalSearchFilters(null)).toEqual({});
    expect(normalizeGlobalSearchFilters([])).toEqual({});
    expect(normalizeGlobalSearchFilters({ voiceCounts: "2" })).toEqual({});
  });
});
