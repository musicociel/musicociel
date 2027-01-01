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
      format: "abc",
      hasLyrics: true,
      hasScore: true,
      scoreVoiceCount: 1,
    });
    expect(song.hasChords).toBeUndefined();
  });

  it("indexes the number of ABC voices", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "tune.abc",
      "commit",
      "hash",
      "X:1\nT:Two voices\nK:G\nV:1\nG4 |\nV:2\nG,4 |\n",
    );

    expect(song.scoreVoiceCount).toBe(2);
  });

  it("detects ABC chord annotations", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "tune.abc",
      "commit",
      "hash",
      'X:1\nT:ABC Chords\nK:G\n"G"G4 |\nw:Al-le-lu-ia\n',
    );

    expect(song).toMatchObject({
      hasLyrics: true,
      hasChords: true,
      hasScore: true,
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
      format: "nwctxt",
      hasLyrics: true,
      hasScore: true,
      scoreVoiceCount: 1,
    });
  });

  it("counts split-stem NWCTXT voices", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "split.nwctxt",
      "commit",
      "hash",
      `!NoteWorthyComposer(2.751)
|SongInfo|Title:"Split voices"
|AddStaff|Name:"Women"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Chord|Dur:4th|Pos:0|Dur2:4th|Pos2:-3
|Chord|Dur:4th|Pos:1|Dur2:4th|Pos2:-2
|Bar
!NoteWorthyComposer-End
`,
    );

    expect(song.scoreVoiceCount).toBe(2);
  });
});

describe("extractGlobalSearchSong content features", () => {
  it("detects lyrics and inline guitar chords in ChordPro", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "song.cho",
      "commit",
      "hash",
      "{title: Song}\n[C]Hello [G]there\n",
    );

    expect(song).toMatchObject({
      format: "chordpro",
      hasLyrics: true,
      hasChords: true,
    });
    expect(song.hasScore).toBeUndefined();
  });

  it("detects instrumental chord grids without lyrics", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "instrumental.cho",
      "commit",
      "hash",
      "{title: Instrumental}\n{start_of_grid}\n| C . G . |\n{end_of_grid}\n",
    );

    expect(song).toMatchObject({
      format: "chordpro",
      hasChords: true,
    });
    expect(song.hasLyrics).toBeUndefined();
    expect(song.hasScore).toBeUndefined();
  });

  it("detects lyrics and chords in OpenSong XML", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "opensong.xml",
      "commit",
      "hash",
      `<song><title>Lantern Way</title><author>Rina Vale</author><key>G</key><lyrics>[V1]
.G      D
At dawn we lift the lantern high
</lyrics></song>`,
    );

    expect(song).toMatchObject({
      format: "opensong",
      title: "Lantern Way",
      artist: "Rina Vale",
      key: "G",
      hasLyrics: true,
      hasChords: true,
    });
    expect(song.hasScore).toBeUndefined();
  });

  it("detects chords in embedded ABC without classifying it as a score", () => {
    const song = extractGlobalSearchSong(
      "e2e",
      "embedded.cho",
      "commit",
      "hash",
      '{title: Embedded}\n{start_of_abc}\nX:1\nK:G\n"G"GAB|\n{end_of_abc}\n',
    );

    expect(song.format).toBe("chordpro");
    expect(song.hasChords).toBe(true);
    expect(song.hasScore).toBeUndefined();
  });
});
