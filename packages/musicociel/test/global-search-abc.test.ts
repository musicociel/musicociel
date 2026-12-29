import { describe, expect, it } from "vitest";
import { extractGlobalSearchSong } from "../src/client/lib/global-search.js";

describe("extractGlobalSearchSong with ABC", () => {
  it("indexes ABC metadata and lyrics", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "tune.abc",
      "commit",
      "X:1\nT:ABC Title\nC:ABC Composer\nK:G\nG4 |\nw:Al-le-lu-ia\n",
    );

    expect(song).toMatchObject({
      title: "ABC Title",
      artist: "ABC Composer",
      key: "G",
      firstLyricLine: "Alleluia",
      lyrics: "Alleluia",
    });
  });
});
