import { describe, expect, it } from "vitest";
import {
  extractSongMetadata,
  extractSongMetadataFields,
  parseSong,
  parseSongOrEmpty,
  scanLibrary,
  songFormat,
} from "../src/core/index.js";

const nwctxtSong = `!NoteWorthyComposer(2.751)
|SongInfo|Title:"NWCTXT Title"|Author:"NWCTXT Composer"
|AddStaff|Name:"Melody"|Label:"Melody"
|Lyric1|Text:"Test-ing lyrics\\n"
|Clef|Type:Treble
|Key|Signature:F#,C#|Tonic:D
|TimeSig|Signature:4/4
|Tempo|Tempo:90
|Note|Dur:Whole|Pos:-6
|Bar
!NoteWorthyComposer-End
`;

const openSongXml = `<?xml version="1.0"?>
<!-- Original OpenSong test text -->
<song><title>Quiet Beacon</title><author>Rina Vale</author><key>G</key>
<lyrics>[V1]
.G       D
We carry light across the inlet
</lyrics></song>`;

describe("extractSongMetadataFields", () => {
  it("preserves NWCTXT copyright and comments lost by ChordPro normalization", () => {
    const fields = extractSongMetadataFields(
      "metadata.nwctxt",
      `!NoteWorthyComposer(2.751)
|SongInfo|Title:"Metadata Title"|Author:"Composer"|Lyricist:"Writer"|Copyright1:"Copyright one"|Copyright2:"Copyright two"|Comments:"First comment"
|AddStaff|Name:"Melody"
|Clef|Type:Treble
|Key|Signature:|Tonic:C
|TimeSig|Signature:4/4
|Note|Dur:Whole|Pos:0
|Bar
!NoteWorthyComposer-End
`,
    );

    expect(fields).toContainEqual({ name: "title", value: "Metadata Title" });
    expect(fields).toContainEqual({ name: "artist", value: "Composer" });
    expect(fields).toContainEqual({ name: "lyricist", value: "Writer" });
    expect(fields).toContainEqual({
      name: "copyright",
      value: "Copyright one\nCopyright two",
    });
    expect(fields).toContainEqual({
      name: "comments",
      value: "First comment",
    });
    expect(fields).toContainEqual({ name: "time", value: "4/4" });
    expect(fields).toContainEqual({ name: "key", value: "C" });
  });

  it("keeps OpenSong and ChordPro format-specific metadata", () => {
    expect(
      extractSongMetadataFields(
        "song.opensong",
        `<song><title>Open title</title><copyright>Open copyright</copyright><ccli>123</ccli><key>G</key><lyrics> la</lyrics></song>`,
      ),
    ).toEqual(
      expect.arrayContaining([
        { name: "copyright", value: "Open copyright" },
        { name: "ccli", value: "123" },
      ]),
    );
    expect(
      extractSongMetadataFields(
        "song.cho",
        `{title: Chord title}
{meta: lyricist Chord writer}
{comment_italic: ignored}
la
`,
      ),
    ).toEqual(
      expect.arrayContaining([
        { name: "title", value: "Chord title" },
        { name: "lyricist", value: "Chord writer" },
      ]),
    );
  });
});

describe("library scanning", () => {
  it("only lists setlists that pass full validation", async () => {
    const contents = new Map([
      [
        "valid.musicociel",
        "format: musicociel/1\ntype: setlist\ntitle: Songs\nentries: []\n",
      ],
      [
        "invalid.musicociel",
        "format: musicociel/1\ntype: setlist\ntitle: Broken\n",
      ],
    ]);
    const scan = await scanLibrary({
      files: [...contents.keys()].map((path) => ({ path })),
      async read(path) {
        return contents.get(path)!;
      },
    });

    expect(scan.setlists).toEqual(["valid.musicociel"]);
  });

  it("recognizes OpenSong by extension or a bounded XML-root sniff", () => {
    expect(songFormat("quiet.opensong")).toBe("opensong");
    expect(songFormat("quiet.xml", openSongXml)).toBe("opensong");
    expect(songFormat("plain.xml", "<song><lyrics /></song>")).toBe("opensong");
    expect(songFormat("spaced.xml", "<song ><lyrics /></song>")).toBe(
      "opensong",
    );
    expect(
      songFormat("song-book.xml", "<song-book></song-book>"),
    ).toBeUndefined();
    expect(songFormat("songs.xml", "<songs></songs>")).toBeUndefined();
    expect(
      songFormat(
        "openlyrics.xml",
        '<song xmlns="http://openlyrics.info/namespace/2009/song"><lyrics /></song>',
      ),
    ).toBeUndefined();
    expect(songFormat("quiet", `\uFEFF${openSongXml}`)).toBe("opensong");
    expect(
      songFormat("notes.xml", "<library><title>Notes</title></library>"),
    ).toBeUndefined();
    expect(
      songFormat("large.xml", `<song>${"x".repeat(1024 * 1024)}</song>`),
    ).toBeUndefined();
    expect(songFormat("song.cho")).toBe("chordpro");
    expect(songFormat("song.abc")).toBe("abc");
    expect(songFormat("song.nwctxt")).toBe("nwctxt");
    expect(parseSong("song.nwctxt", nwctxtSong).lines).toContainEqual(
      expect.objectContaining({ type: "directive", name: "start_of_abc" }),
    );
    expect(parseSong("quiet.xml", openSongXml).lines).toContainEqual(
      expect.objectContaining({ type: "directive", name: "start_of_verse" }),
    );
    expect(() =>
      parseSong("quiet.xml", "<song><lyrics>unfinished</song>", "opensong"),
    ).toThrow("Invalid OpenSong XML");
  });

  it("scans chordpro, ABC, NWCTXT, and sniffed OpenSong files but ignores unrelated XML", async () => {
    const abc = "X:1\nT:ABC Title\nC:ABC Composer\nM:4/4\nK:G\nG4\n";
    const contents = new Map([
      ["known.cho", "{title: ChordPro Title}\nLyrics\n"],
      ["tune.abc", abc],
      ["score.nwctxt", nwctxtSong],
      ["quiet.opensong", openSongXml],
      ["quiet.xml", openSongXml],
      ["extensionless", openSongXml],
      ["notes.xml", "<library><title>Notes</title></library>"],
      ["readme.txt", "plain notes"],
    ]);
    const reads: string[] = [];
    const scan = await scanLibrary({
      files: [...contents.keys()].map((path) => ({ path })),
      async read(path) {
        reads.push(path);
        return contents.get(path)!;
      },
    });

    expect(scan.songs.map(({ path, title }) => ({ path, title }))).toEqual([
      { path: "known.cho", title: "ChordPro Title" },
      { path: "tune.abc", title: "ABC Title" },
      { path: "score.nwctxt", title: "NWCTXT Title" },
      { path: "quiet.opensong", title: "Quiet Beacon" },
      { path: "quiet.xml", title: "Quiet Beacon" },
      { path: "extensionless", title: "Quiet Beacon" },
    ]);
    expect(reads).not.toContain("readme.txt");
    expect(reads).toContain("notes.xml");
  });

  it("keeps malformed OpenSong files searchable by filename", async () => {
    const path = "songs/broken_song.opensong";
    const content = "<song><lyrics>unfinished";
    const metadata = extractSongMetadata(path, content);

    expect(metadata).toEqual({
      path,
      title: "broken song",
    });
    const scan = await scanLibrary({
      files: [{ path }],
      async read() {
        return content;
      },
    });
    expect(scan.songs).toEqual([metadata]);
  });

  it("returns an empty song when OpenSong parsing fails", () => {
    const parsed = parseSongOrEmpty(
      "songs/broken.opensong",
      "<song><lyrics>unfinished",
    );

    expect(parsed.song.lines).toEqual([]);
    expect("error" in parsed).toBe(true);
  });

  it("associates arrangement .musicociel files with their companion songs without duplicating entries", async () => {
    const contents = new Map([
      ["amazing-grace.cho", "{title: Amazing Grace}\n[G]Amazing grace\n"],
      [
        "amazing-grace.musicociel",
        [
          "format: musicociel/1",
          "leadsheet: amazing-grace.cho",
          "tracks:",
          "  - id: p1",
          "    name: Piano",
          "    file: audio/amazing-grace-p1.opus",
          "  - id: v1",
          "    name: Vocals",
          "    file: audio/amazing-grace-v1.opus",
          "",
        ].join("\n"),
      ],
      ["quiet/quiet.cho", "{title: Quiet Song}\nLyrics\n"],
      [
        "quiet/quiet.musicociel",
        [
          "format: musicociel/1",
          "tracks:",
          "  - id: g1",
          "    name: Guitar",
          "    file: audio/g1.opus",
          "",
        ].join("\n"),
      ],
      [
        "sunday.musicociel",
        "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries: []\n",
      ],
    ]);

    const scan = await scanLibrary({
      files: [...contents.keys()].map((path) => ({ path })),
      async read(path) {
        return contents.get(path)!;
      },
    });

    expect(scan.setlists).toEqual(["sunday.musicociel"]);
    expect(scan.songs).toEqual([
      {
        path: "amazing-grace.cho",
        title: "Amazing Grace",
        arrangementPath: "amazing-grace.musicociel",
        trackCount: 2,
      },
      {
        path: "quiet/quiet.cho",
        title: "Quiet Song",
        arrangementPath: "quiet/quiet.musicociel",
        trackCount: 1,
      },
    ]);
  });
});
