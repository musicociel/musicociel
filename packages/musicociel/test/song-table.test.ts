import { describe, expect, it } from "vitest";
import type { CachedLibrary } from "../src/client/lib/library.js";
import {
  DEFAULT_SONG_TABLE_SETTINGS,
  parseSongTableSettings,
  songTablePage,
  songTableRows,
  songTableValue,
  type SongTableRow,
} from "../src/client/lib/song-table.js";

const rows: SongTableRow[] = [
  {
    kind: "song",
    library: "Équipe",
    path: "songs/2-matin.cho",
    title: "Matin 2",
    artist: "Élodie",
    key: "C",
  },
  {
    kind: "song",
    library: "Équipe",
    path: "songs/10-matin.cho",
    title: "Matin 10",
    artist: "",
    key: "G",
  },
  {
    kind: "song",
    library: "Choir",
    path: "evening/song.cho",
    title: "Soir",
    artist: "Élodie",
    key: "",
  },
  {
    kind: "setlist",
    library: "Choir",
    path: "setlists/service.musicociel",
    title: "Sunday Service",
  },
];

function page(
  items: SongTableRow[],
  options: Partial<Parameters<typeof songTablePage>[1]> = {},
) {
  return songTablePage(items, {
    query: "",
    kind: "song",
    sort: { column: "title", descending: false },
    page: 0,
    ...options,
  });
}

describe("song table", () => {
  it("builds song and setlist rows using the displayed song title", () => {
    const content: CachedLibrary = {
      songs: [
        {
          path: "songs/file.cho",
          title: "Filename title",
          metadataTitle: "Metadata title",
          artist: "Artist",
          key: "D",
        },
      ],
      setlists: [{ path: "setlists/sunday.musicociel", title: "Sunday" }],
    };

    expect(songTableRows([{ name: "Choir", content }])).toEqual([
      {
        kind: "song",
        library: "Choir",
        path: "songs/file.cho",
        title: "Metadata title",
        artist: "Artist",
        key: "D",
      },
      {
        kind: "setlist",
        library: "Choir",
        path: "setlists/sunday.musicociel",
        title: "Sunday",
      },
    ]);
  });

  it("filters every term across accents, library names, and paths", () => {
    expect(page(rows, { query: "elodie matin" }).rows).toEqual([rows[0]]);
    expect(page(rows, { query: "equipe songs/10" }).rows).toEqual([rows[1]]);
    expect(page(rows, { query: "choir evening soir" }).rows).toEqual([rows[2]]);
    expect(page(rows, { kind: "setlist" }).rows).toEqual([rows[3]]);
  });

  it("sorts every column with numeric collation and empty-last values", () => {
    expect(
      page(rows, {
        sort: { column: "title", descending: false },
      }).rows.map(({ title }) => title),
    ).toEqual(["Matin 2", "Matin 10", "Soir"]);
    const artistRows = [
      ...rows.slice(0, 3),
      { ...rows[0]!, title: "Zoo", path: "zoo.cho", artist: "Zoé" },
    ];
    expect(
      page(artistRows, {
        sort: { column: "artist", descending: false },
      }).rows.map(({ path }) => path),
    ).toEqual([
      "songs/2-matin.cho",
      "evening/song.cho",
      "zoo.cho",
      "songs/10-matin.cho",
    ]);
    expect(
      page(artistRows, {
        sort: { column: "artist", descending: true },
      }).rows.map(({ path }) => path),
    ).toEqual([
      "zoo.cho",
      "songs/2-matin.cho",
      "evening/song.cho",
      "songs/10-matin.cho",
    ]);
    expect(
      page(rows, { sort: { column: "key", descending: false } }).rows.map(
        ({ key }) => key ?? "",
      ),
    ).toEqual(["C", "G", ""]);
    expect(
      page(rows, { sort: { column: "key", descending: true } }).rows.map(
        ({ key }) => key ?? "",
      ),
    ).toEqual(["G", "C", ""]);
    expect(
      page(rows, { sort: { column: "library", descending: false } }).rows.map(
        ({ library }) => library,
      ),
    ).toEqual(["Choir", "Équipe", "Équipe"]);
    expect(
      page(rows, { sort: { column: "folder", descending: false } }).rows.map(
        ({ path }) => path,
      ),
    ).toEqual(["evening/song.cho", "songs/2-matin.cho", "songs/10-matin.cho"]);
    expect(
      page(rows, { sort: { column: "file", descending: false } }).rows.map(
        ({ path }) => path,
      ),
    ).toEqual(["songs/2-matin.cho", "songs/10-matin.cho", "evening/song.cho"]);
  });

  it("breaks ties by title, library, then path", () => {
    const tied = [
      { ...rows[0]!, title: "Same", library: "B", path: "z/file.cho" },
      { ...rows[0]!, title: "Same", library: "A", path: "z/a.cho" },
      { ...rows[0]!, title: "Same", library: "A", path: "a/z.cho" },
      { ...rows[0]!, title: "Alpha", library: "B", path: "a/a.cho" },
    ];
    expect(
      page(tied, { sort: { column: "artist", descending: false } }).rows.map(
        ({ library, path }) => `${library}/${path}`,
      ),
    ).toEqual(["B/a/a.cho", "A/a/z.cho", "A/z/a.cho", "B/z/file.cho"]);
  });

  it("paginates, clamps requested pages, and always reports one page minimum", () => {
    const many = Array.from({ length: 5 }, (_, index) => ({
      ...rows[0]!,
      path: `${index}.cho`,
      title: `Song ${index}`,
    }));
    expect(page(many, { pageSize: 2, page: 1 })).toMatchObject({
      page: 1,
      pageCount: 3,
      total: 5,
      rows: [many[2], many[3]],
    });
    expect(page(many, { pageSize: 2, page: 9 }).page).toBe(2);
    expect(page(many, { page: -1 }).page).toBe(0);
    expect(page([], { query: "missing" })).toMatchObject({
      page: 0,
      pageCount: 1,
      total: 0,
      rows: [],
    });
  });

  it("splits folder and file values, including root-level paths", () => {
    expect(songTableValue(rows[0]!, "folder")).toBe("songs");
    expect(songTableValue(rows[0]!, "file")).toBe("2-matin.cho");
    expect(songTableValue({ ...rows[0]!, path: "root.cho" }, "folder")).toBe(
      "",
    );
  });

  it("validates stored settings per field and always keeps the title column", () => {
    expect(parseSongTableSettings("{")).toEqual(DEFAULT_SONG_TABLE_SETTINGS);
    expect(parseSongTableSettings(null)).toEqual(DEFAULT_SONG_TABLE_SETTINGS);
    expect(
      parseSongTableSettings({
        columns: ["artist", "invalid", "artist"],
        sort: { column: "file", descending: true },
        kind: "setlist",
      }),
    ).toEqual({
      columns: ["title", "artist"],
      sort: { column: "file", descending: true },
      kind: "setlist",
    });
    expect(
      parseSongTableSettings({
        columns: "artist",
        sort: { column: "invalid", descending: "yes" },
        kind: "invalid",
      }),
    ).toEqual(DEFAULT_SONG_TABLE_SETTINGS);
  });
});
