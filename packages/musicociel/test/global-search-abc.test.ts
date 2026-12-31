import { describe, expect, it } from "vitest";
import { extractGlobalSearchSong } from "../src/client/lib/global-search.js";

describe("extractGlobalSearchSong with ABC", () => {
  it("indexes ABC metadata and lyrics", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "tune.abc",
      "commit",
      "hash",
      "X:1\nT:ABC Title\nC:ABC Composer\nK:G\nG4 |\nw:Al-le-lu-ia\n",
    );

    expect(song).toMatchObject({
      title: "ABC Title",
      artist: "ABC Composer",
      key: "G",
      firstLyricLine: "Alleluia",
      searchLyrics: "alleluia",
    });
  });
});

describe("extractGlobalSearchSong with NWCTXT", () => {
  it("indexes converted metadata and lyrics", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "tune.nwctxt",
      "commit",
      "hash",
      `!NoteWorthyComposer(2.751)
|SongInfo|Title:"NWCTXT Title"|Author:"NWCTXT Composer"
|AddStaff
|Lyric1|Text:"Al-le-lu-ia\\n"
|Clef|Type:Treble
|Key|Signature:F#|Tonic:G
|TimeSig|Signature:4/4
|Note|Dur:4th|Pos:-6
|Note|Dur:4th|Pos:-6
|Note|Dur:4th|Pos:-6
|Note|Dur:4th|Pos:-6
!NoteWorthyComposer-End
`,
    );

    expect(song).toMatchObject({
      title: "NWCTXT Title",
      artist: "NWCTXT Composer",
      key: "G",
      firstLyricLine: "Alleluia",
      searchLyrics: "alleluia",
    });
  });
});
