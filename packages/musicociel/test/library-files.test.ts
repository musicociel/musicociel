import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  makeGlobalSearchSetlist,
  searchGlobalSetlists,
} from "../src/client/lib/global-search.js";
import {
  fileKind,
  filesAt,
  folderFromParam,
  folderListing,
  folderParam,
  isValidEntryName,
} from "../src/client/lib/library-files.js";

const paths = [
  "readme.txt",
  "songs/b.cho",
  "songs/a.cho",
  "songs/live/c.cho",
  "songs-old/d.cho",
  "empty/.gitkeep",
];

describe("library files", () => {
  it("lists one folder level with every file type", () => {
    expect(folderListing(paths, "")).toEqual({
      folders: [
        { name: "empty", path: "empty" },
        { name: "songs", path: "songs" },
        { name: "songs-old", path: "songs-old" },
      ],
      files: [{ name: "readme.txt", path: "readme.txt" }],
    });
    expect(
      folderListing(paths, "songs").files.map((file) => file.name),
    ).toEqual(["a.cho", "b.cho"]);
    expect(folderListing(paths, "empty")).toEqual({ folders: [], files: [] });
  });

  it("selects a file or a whole folder without matching name prefixes", () => {
    expect(filesAt(paths, "songs")).toEqual([
      "songs/b.cho",
      "songs/a.cho",
      "songs/live/c.cho",
    ]);
    expect(filesAt(paths, "readme.txt")).toEqual(["readme.txt"]);
  });

  it("keeps folders named like other library routes reachable", () => {
    for (const folder of ["", "songs", "edit/x", "setlist", "~draft"])
      expect(folderFromParam(folderParam(folder))).toBe(folder);
    expect(folderParam("edit/x")).toBe("~edit/x");
    expect(folderParam("songs")).toBe("songs");
  });

  it("rejects names that would escape or break a folder", () => {
    for (const name of ["", " ", "a/b", "a\\b", "..", ".git", ".gitkeep"])
      expect(isValidEntryName(name)).toBe(false);
    expect(isValidEntryName("Été 2024.pdf")).toBe(true);
  });

  it("classifies every notation and text song extension as a song", () => {
    for (const path of ["song.cho", "song.opensong", "song.abc", "song.nwctxt"])
      expect(fileKind(path)).toBe("song");
    expect(fileKind("set.musicociel")).toBe("setlist");
    expect(fileKind("readme.txt")).toBe("other");
  });
});

describe("setlist search", () => {
  const setlists = [
    makeGlobalSearchSetlist("band", "setlists/a.musicociel", "Été show"),
    makeGlobalSearchSetlist("band", "setlists/b.musicociel", "Rehearsal"),
  ];

  it("matches every term against title and path without accents", () => {
    expect(searchGlobalSetlists(setlists, "ete show")).toEqual([setlists[0]]);
    expect(searchGlobalSetlists(setlists, "b.musicociel")).toEqual([
      setlists[1],
    ]);
    expect(searchGlobalSetlists(setlists, "")).toEqual(setlists);
  });
});
