import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  searchGlobalSongs,
  type GlobalSearchSong,
} from "../src/client/lib/global-search.js";
import {
  emptySearchIndexLibrary,
  searchIndexHasCurrentFormat,
  updateSearchIndexFiles,
  type SearchIndexFileState,
} from "../src/client/lib/global-search-indexer.js";
import { GlobalSearchIndexStore } from "../src/client/lib/global-search-store.js";
import { scanLibrary } from "../src/core/index.js";

const encoder = new TextEncoder();

function input(path: string, fingerprint: string, commit?: string) {
  return {
    path,
    fingerprint,
    contentHash: `hash:${fingerprint}`,
    ...(commit ? { commit } : {}),
  };
}

function contents(entries: Record<string, string>) {
  return new Map(
    Object.entries(entries).map(([path, text]) => [path, encoder.encode(text)]),
  );
}

describe("incremental global search indexing", () => {
  it("reuses unchanged files and indexes only changed files", async () => {
    const libraryFiles = [
      input("a.cho", "1"),
      input("b.cho", "1"),
      input("notes.txt", "1"),
    ];
    const text = {
      "a.cho": "{title: Alpha}\nAlpha lyrics",
      "b.cho": "{title: Beta}\nBeta lyrics",
      "notes.txt": "not a song",
    };
    const first = await updateSearchIndexFiles({
      library: "band",
      commit: "commit-1",
      files: libraryFiles,
      existing: emptySearchIndexLibrary(),
      readMany: async () => contents(text),
    });

    expect(first.data.songs.map((song) => song.title)).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(first.data.files.map((file) => file.kind)).toEqual([
      "song",
      "song",
      "other",
    ]);

    const unchanged = await updateSearchIndexFiles({
      library: "band",
      commit: "commit-2",
      files: libraryFiles,
      existing: first.data,
      readMany: async () => {
        throw new Error("unchanged files must not be read");
      },
    });
    expect(unchanged.changed).toBe(false);
    expect(unchanged.data).toBe(first.data);

    const reads: string[] = [];
    const changed = await updateSearchIndexFiles({
      library: "band",
      commit: "commit-2",
      files: [
        input("a.cho", "2"),
        input("b.cho", "1"),
        input("notes.txt", "1"),
      ],
      existing: first.data,
      readMany: async (paths) => {
        reads.push(...paths);
        return contents({ ...text, "a.cho": "{title: Alpha updated}\nNew" });
      },
    });
    expect(reads).toEqual(["a.cho"]);
    expect(changed.data.songs[0]).toMatchObject({
      title: "Alpha updated",
      commit: "commit-2",
    });
    expect(changed.data.songs[1]).toBe(first.data.songs[1]);

    const deleted = await updateSearchIndexFiles({
      library: "band",
      commit: "commit-3",
      files: [input("a.cho", "2")],
      existing: changed.data,
      readMany: async () => {
        throw new Error("deletions must not be read");
      },
    });
    expect(deleted.data.songs.map((song) => song.path)).toEqual(["a.cho"]);
    expect(deleted.data.files.map((file) => file.path)).toEqual(["a.cho"]);
  });

  it("reindexes unchanged files stored by an older index format", async () => {
    const first = await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files: [input("a.cho", "1")],
      existing: emptySearchIndexLibrary(),
      readMany: async () => contents({ "a.cho": "{title: Alpha}\nLyrics" }),
    });
    const legacyFiles = first.data.files.map(
      ({ formatVersion: _formatVersion, ...file }) => file,
    ) as SearchIndexFileState[];
    const reads: string[] = [];

    const migrated = await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files: [input("a.cho", "1")],
      existing: { ...first.data, files: legacyFiles },
      readMany: async (paths) => {
        reads.push(...paths);
        return contents({ "a.cho": "{title: Alpha}\nLyrics" });
      },
    });

    expect(searchIndexHasCurrentFormat(first.data)).toBe(true);
    expect(
      searchIndexHasCurrentFormat({ ...first.data, files: legacyFiles }),
    ).toBe(false);
    expect(reads).toEqual(["a.cho"]);
    expect(migrated.data.songs[0]?.title).toBe("Alpha");
  });

  it("keeps publication commits for unchanged and changed files", async () => {
    const first = await updateSearchIndexFiles({
      library: "band",
      commit: "library-head-1",
      files: [input("a.cho", "1", "file-commit-1")],
      existing: emptySearchIndexLibrary(),
      readMany: async () => contents({ "a.cho": "{title: Alpha}\nLyrics" }),
    });
    expect(first.data.songs[0]?.commit).toBe("file-commit-1");

    const unchanged = await updateSearchIndexFiles({
      library: "band",
      commit: "library-head-2",
      files: [input("a.cho", "1", "file-commit-2")],
      existing: first.data,
      readMany: async () => contents({}),
    });
    expect(unchanged.data.songs[0]?.commit).toBe("file-commit-1");

    const changed = await updateSearchIndexFiles({
      library: "band",
      commit: "library-head-2",
      files: [input("a.cho", "2", "file-commit-2")],
      existing: first.data,
      readMany: async () =>
        contents({ "a.cho": "{title: Alpha updated}\nLyrics" }),
    });
    expect(changed.data.songs[0]?.commit).toBe("file-commit-2");
  });

  it("indexes two thousand songs once and reuses them without reads", async () => {
    const files = Array.from({ length: 2000 }, (_, index) =>
      input(`songs/song-${index}.cho`, "1"),
    );
    const source = (path: string) =>
      `{title: ${path}}\nLyrics for ${path}\nMore words in the song`;
    const first = await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files,
      existing: emptySearchIndexLibrary(),
      readMany: async (paths) =>
        new Map(
          paths.map((path) => [path, encoder.encode(source(path))] as const),
        ),
    });

    expect(first.data.complete).toBe(true);
    expect(first.data.songs).toHaveLength(2000);
    const second = await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files,
      existing: first.data,
      readMany: async () => {
        throw new Error("unchanged large libraries must not be read again");
      },
    });
    expect(second.changed).toBe(false);
    expect(second.data).toBe(first.data);
  });

  it("indexes setlists without treating arrangements as songs", async () => {
    const result = await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files: [
        input("set.musicociel", "1"),
        input("arr.musicociel", "1"),
        input("arr.cho", "1"),
      ],
      existing: emptySearchIndexLibrary(),
      readMany: async () =>
        contents({
          "set.musicociel":
            "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries: []\n",
          "arr.musicociel":
            "format: musicociel/1\ntype: arrangement\ntitle: Arrangement\nleadsheet: arr.cho\n",
          "arr.cho": "{title: Arrangement song}\nLyrics\n",
        }),
    });

    expect(result.data.setlists).toHaveLength(1);
    expect(result.data.setlists[0]).toMatchObject({
      title: "Sunday",
      path: "set.musicociel",
    });
    expect(result.data.songs).toHaveLength(1);
    expect(result.data.files.map((file) => file.kind)).toEqual([
      "setlist",
      "arrangement",
      "song",
    ]);
    expect(result.data.files[1]?.songPath).toBe("arr.cho");
  });
  it("associates arrangements with valid songs added in a later index update", async () => {
    const arrangement = "format: musicociel/1\ntype: arrangement\ntracks: []\n";
    const openSong =
      "<song><title>Lantern Way</title><lyrics>At dawn</lyrics></song>";
    const first = await updateSearchIndexFiles({
      library: "band",
      commit: "commit-1",
      files: [input("arr.musicociel", "1")],
      existing: emptySearchIndexLibrary(),
      readMany: async () => contents({ "arr.musicociel": arrangement }),
    });
    expect(first.data.files[0]).toMatchObject({
      kind: "arrangement",
    });
    expect(first.data.files[0]?.songPath).toBeUndefined();

    const reads: string[] = [];
    const second = await updateSearchIndexFiles({
      library: "band",
      commit: "commit-2",
      files: [input("arr.musicociel", "1"), input("arr.xml", "1")],
      existing: first.data,
      readMany: async (paths) => {
        reads.push(...paths);
        return contents({ "arr.xml": openSong });
      },
    });

    expect(reads).toEqual(["arr.xml"]);
    expect(second.data.files[0]).toMatchObject({
      kind: "arrangement",
      songPath: "arr.xml",
    });
  });

  it("uses the only valid song in a folder as an arrangement fallback", async () => {
    const result = await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files: [
        input("songs/performance.musicociel", "1"),
        input("songs/melody.cho", "1"),
      ],
      existing: emptySearchIndexLibrary(),
      readMany: async () =>
        contents({
          "songs/performance.musicociel":
            "format: musicociel/1\ntype: arrangement\ntracks: []\n",
          "songs/melody.cho": "{title: Melody}\nLyrics\n",
        }),
    });

    expect(result.data.files[0]).toMatchObject({
      kind: "arrangement",
      songPath: "songs/melody.cho",
    });
  });

  it("reports indexing progress for files that need parsing", async () => {
    const progress: Array<{ done: number; total: number }> = [];
    await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files: [input("a.cho", "1"), input("b.cho", "1")],
      existing: emptySearchIndexLibrary(),
      readMany: async () =>
        contents({
          "a.cho": "{title: Alpha}\nLyrics",
          "b.cho": "{title: Beta}\nLyrics",
        }),
      onProgress: (value) => progress.push(value),
    });

    expect(progress).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
  });
});

describe("persistent global search index", () => {
  it("round-trips a library index through IndexedDB", async () => {
    const databaseName = `search-index-test-${Math.random().toString(36).slice(2)}`;
    const store = new GlobalSearchIndexStore(databaseName);
    const indexed = await updateSearchIndexFiles({
      library: "band",
      commit: "commit",
      files: [input("a.cho", "1"), input("set.musicociel", "1")],
      existing: emptySearchIndexLibrary(),
      readMany: async () =>
        contents({
          "a.cho": "{title: Alpha}\n{key: Em}\nAlpha lyrics",
          "set.musicociel":
            "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries: []\n",
        }),
    });
    const data = { ...indexed.data, syncedHead: "commit" };

    await store.save("band", emptySearchIndexLibrary(), data);
    await store.close();
    const reopened = new GlobalSearchIndexStore(databaseName);
    const loaded = await reopened.load("band");

    expect(loaded).toMatchObject({
      complete: true,
      syncedHead: "commit",
    });
    expect(loaded?.songs[0]).toMatchObject({
      title: "Alpha",
      key: "Em",
      searchLyrics: "alpha lyrics",
    });
    expect(loaded?.setlists[0]?.title).toBe("Sunday");
    expect(loaded?.files).toHaveLength(2);
    await reopened.close();
  });
});

describe("library scanning", () => {
  it("does not read files whose paths cannot contain songs or setlists", async () => {
    const reads: string[] = [];
    const scan = await scanLibrary({
      files: [{ path: "cover.png" }, { path: "song.cho" }],
      read: async (path) => {
        reads.push(path);
        return "{title: Song}\nLyrics";
      },
    });

    expect(reads).toEqual(["song.cho"]);
    expect(scan.songs.map((song) => song.path)).toEqual(["song.cho"]);
  });
});

describe("global search query performance", () => {
  it("searches five thousand prenormalized songs quickly", () => {
    const songs: GlobalSearchSong[] = Array.from(
      { length: 5000 },
      (_, index) => {
        const title = `Song ${index}`;
        const lyrics = Array.from(
          { length: 40 },
          (_, line) => `line ${line} with several common french words ${index}`,
        ).join(" ");
        return {
          library: "band",
          path: `songs/song-${index}.cho`,
          commit: "commit",
          contentHash: "hash",
          title,
          firstLyricLine: "line 0",
          searchTitle: title.toLowerCase(),
          searchArtist: "",
          searchPath: `songs/song-${index}.cho song-${index}.cho`,
          searchLyrics: lyrics,
          ...(index % 5 === 0
            ? { hasScore: true as const, scoreVoiceCount: (index % 4) + 1 }
            : {}),
        };
      },
    );

    searchGlobalSongs(songs, "common words");
    const start = performance.now();
    const results = searchGlobalSongs(songs, "common words");
    const filtered = searchGlobalSongs(songs, "common words", {
      requireScore: true,
      voiceCounts: ["1", "4+"],
      libraries: ["band"],
    });
    const duration = performance.now() - start;

    expect(results).toHaveLength(5000);
    expect(filtered.length).toBeGreaterThan(0);
    expect(duration).toBeLessThan(100);
  });
});
