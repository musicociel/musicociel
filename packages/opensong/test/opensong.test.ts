import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  format,
  parse,
  parseLyrics,
  removeControlChars,
  toChordPro,
} from "../src/index.js";
import { metadata, sections } from "@musicociel/chordpro";
import type { OpenSongSong } from "../src/index.js";

const fixture = readFileSync(
  new URL("./fixtures/quiet-harbor.xml", import.meta.url),
  "utf8",
);

describe("OpenSong parsing and formatting", () => {
  it("parses song fields and OpenSong lyric lines", () => {
    const song = parse(fixture);

    expect(song).toMatchObject({
      title: "Harbor of Quiet Sparks",
      author: "Rina Vale",
      copyright: "© 2026 Original exercise",
      ccli: "1234567",
      key: "G",
      aka: "Lantern at the inlet",
      capo: 2,
      capo_print: true,
      presentation: ["V1", "C", "V2", "C", "B", "C", "Unknown"],
    });
    expect(song.lyrics).toContainEqual({ type: "[", name: "V" });
    expect(song.lyrics).toContainEqual({
      type: ";",
      content: "A quiet line from the keeper",
    });
    expect(song.lyrics).toContainEqual({ type: "---" });
    expect(song.lyrics).toContainEqual({ type: "-!!" });
    expect(song.lyrics).toContainEqual({
      type: ".",
      chords: [{ chord: "G", width: 8 }, { chord: "D" }],
      lyrics: [
        {
          verse: "1",
          parts: ["A small ", "lantern marks the harbor"],
        },
        {
          verse: "2",
          parts: ["The calm", " tide carries paper stars"],
        },
      ],
    });
  });

  it("formats to XML and round-trips the parsed song", () => {
    const song = parse(fixture);
    expect(parse(format(song))).toEqual(song);
  });

  it("converts metadata, section types, labels, compacted verses, and presentation", () => {
    const song = toChordPro(parse(fixture));
    expect(metadata(song)).toMatchObject({
      title: "Harbor of Quiet Sparks",
      artist: "Rina Vale",
      key: "G",
      capo: 2,
      copyright: "© 2026 Original exercise",
      ccli: "1234567",
      subtitle: "Lantern at the inlet",
    });

    expect(
      sections(song)
        .filter((section) => section.label)
        .map(({ type, label }) => ({ type, label })),
    ).toEqual([
      { type: "verse", label: "V1" },
      { type: "chorus", label: "C" },
      { type: "verse", label: "V2" },
      { type: "chorus", label: "C" },
      { type: "bridge", label: "B" },
      { type: "chorus", label: "C" },
    ]);
    expect(song.lines).toContainEqual(
      expect.objectContaining({
        type: "directive",
        name: "comment",
        args: "A quiet line from the keeper",
      }),
    );
    expect(song.lines).toContainEqual(
      expect.objectContaining({
        type: "lyrics",
        raw: "[G]A small [D]lantern marks the harbor",
      }),
    );
  });

  it("collapses multiline metadata without creating lyric lines", () => {
    const converted = toChordPro(
      parse(
        "<song><copyright>© 2026\nOriginal exercise</copyright><lyrics>[V]\nA quiet morning</lyrics></song>",
      ),
    );

    expect(metadata(converted).copyright).toBe("© 2026 Original exercise");
    expect(sections(converted)).toMatchObject([{ type: "verse", label: "V" }]);
    expect(sections(converted)).toHaveLength(1);
  });

  it("converts control characters and preserves a chord after the lyric text", () => {
    expect(removeControlChars("quiet_||shore")).toBe("quiet  shore");
    expect(removeControlChars("quiet_||shore\t \n")).toBe("quiet  shore ");
    const song = parse(
      "<song><lyrics>[V]\n.G             D\n1Hi\n</lyrics></song>",
    );
    const converted = toChordPro(song);
    expect(
      converted.lines.find(
        (line) =>
          line.type === "lyrics" &&
          line.segments?.some((part) => part.chord === "D"),
      )?.segments,
    ).toEqual([
      { chord: "G", lyrics: "Hi" },
      { chord: "D", lyrics: "" },
    ]);
  });

  it("uses document order when presentation is missing or whitespace", () => {
    for (const presentation of ["", " \n\t "]) {
      const song = parse(
        `<song><presentation>${presentation}</presentation><lyrics>[C]\nReply\n[V]\nOpening</lyrics></song>`,
      );
      expect(song.presentation).toBeUndefined();
      const converted = toChordPro(song);
      expect(
        sections(converted)
          .filter((section) => section.label)
          .map((section) => section.label),
      ).toEqual(["C", "V"]);
    }
  });

  it("bounds expanded presentation output", () => {
    const repeatedPresentation = Array.from({ length: 4_000 }, () => "V").join(
      " ",
    );
    const song = parse(
      `<song><presentation>${repeatedPresentation}</presentation><lyrics>[V]\nOriginal line</lyrics></song>`,
    );

    expect(toChordPro(song).lines).toHaveLength(10_000);
  });

  it("preserves OpenSong slide breaks as unlabeled continuations", () => {
    const converted = toChordPro(
      parse(
        "<song><lyrics>[V]\nFirst part\n---\nSecond part\n-!!\nThird part</lyrics></song>",
      ),
    );
    const convertedSections = sections(converted);

    expect(convertedSections).toMatchObject([
      { index: 0, type: "verse", label: "V" },
      { index: 1, type: "verse", continued: true },
      { index: 2, type: "verse", continued: true },
    ]);
    expect(convertedSections.map(({ label }) => label)).toEqual([
      "V",
      undefined,
      undefined,
    ]);
  });

  it("keeps chord-only rows in ChordPro output with column spacing", () => {
    const instrumental = toChordPro(
      parse("<song><lyrics>[I]\n.G    C    D</lyrics></song>"),
    );
    expect(instrumental.lines).toContainEqual(
      expect.objectContaining({
        type: "lyrics",
        raw: "[G]  [C]  [D]",
      }),
    );

    const compacted = toChordPro(
      parse(
        "<song><lyrics>[V]\n.G    D\n\n1First line\n2Second line</lyrics></song>",
      ),
    );
    expect(
      compacted.lines.filter(
        (line) => line.type === "lyrics" && line.raw === "[G]  [D]",
      ),
    ).toHaveLength(2);
  });

  it("does not double-wrap bracketed chord cues", () => {
    const converted = toChordPro(
      parse("<song><lyrics>[V]\n.[N.C.]  G\nA quiet line</lyrics></song>"),
    );
    expect(converted.lines).toContainEqual(
      expect.objectContaining({
        type: "lyrics",
        raw: "[N.C.]A quiet [G]line",
        segments: [
          { chord: "N.C.", lyrics: "A quiet " },
          { chord: "G", lyrics: "line" },
        ],
      }),
    );
  });

  it("keeps shared chord-only rows when presentation skips the first verse", () => {
    const presented = toChordPro(
      parse(
        "<song><presentation>V2</presentation><lyrics>[V]\n.G    D\n\n1First line\n2Second line</lyrics></song>",
      ),
    );

    expect(presented.lines).toContainEqual(
      expect.objectContaining({
        type: "lyrics",
        raw: "[G]  [D]",
      }),
    );
  });

  it("applies a chord row only to its first unnumbered lyric line", () => {
    const source =
      "<song><lyrics>[V]\n.G    D\nFirst line\n1Verse one\n2Verse two\nSecond line</lyrics></song>";
    const song = parse(source);
    const lyricRows = song.lyrics.filter((line) => line.type === ".");

    expect(lyricRows).toHaveLength(2);
    expect(lyricRows[0]).toMatchObject({
      chords: [{ chord: "G", width: 5 }, { chord: "D" }],
      lyrics: [
        { parts: expect.any(Array) },
        { verse: "1", parts: expect.any(Array) },
        { verse: "2", parts: expect.any(Array) },
      ],
    });
    expect(lyricRows[1]).toEqual({
      type: ".",
      lyrics: [{ parts: ["Second line"] }],
    });
    expect(parse(format(song))).toEqual(song);
  });

  it("keeps bracketed OpenSong lyrics as literal text", () => {
    const converted = toChordPro(
      parse("<song><lyrics>[V]\nSay [softly] now</lyrics></song>"),
    );
    const lyricLine = converted.lines.find((line) => line.type === "lyrics");

    expect(lyricLine).toMatchObject({
      raw: "Say \\[softly\\] now",
      segments: [{ lyrics: "Say [softly] now" }],
    });
  });

  it("escapes ChordPro markers in OpenSong lyrics without adding chords", () => {
    const converted = toChordPro(
      parse(
        "<song><lyrics>[V]\na\\b [softly]\n#hashtag\n{curly}</lyrics></song>",
      ),
    );
    const lyricLines = converted.lines.filter((line) => line.type === "lyrics");

    expect(lyricLines).toMatchObject([
      {
        raw: "a\\\\b \\[softly\\]",
        segments: [{ lyrics: "a\\b [softly]" }],
      },
      { raw: "\\#hashtag", segments: [{ lyrics: "#hashtag" }] },
      { raw: "\\{curly}", segments: [{ lyrics: "{curly}" }] },
    ]);
    expect(
      lyricLines.every((line) =>
        line.segments?.every((segment) => segment.chord === undefined),
      ),
    ).toBe(true);
  });

  it("rejects invalid XML and roots other than song", () => {
    expect(() => parse("<song><lyrics>unfinished</song>")).toThrow(
      "Invalid OpenSong XML",
    );
    expect(() => parse("<library><song/></library>")).toThrow(
      "Unexpected root element: library",
    );
    expect(parse('<song><capo print="false">2</capo></song>').capo_print).toBe(
      false,
    );
  });
});

describe("OpenSong lyric parsing", () => {
  it("does not parse a bare verse number as lyrics without a chord row", () => {
    expect(parseLyrics("[V]\n1")).toEqual([
      { type: "[", name: "V" },
      { type: ".", lyrics: [{ verse: "1", parts: [] }] },
    ]);
  });

  it("parses line kinds and compacted verse digits at column zero", () => {
    expect(
      parseLyrics("[V]\n.G | D\n1Line with_under_score\n;note\n\n---\n-!!"),
    ).toEqual([
      { type: "[", name: "V" },
      {
        type: ".",
        chords: [{ chord: "G", width: 4 }, { chord: "D" }],
        lyrics: [{ verse: "1", parts: ["Line", " with_under_score"] }],
      },
      { type: ";", content: "note" },
      { type: "" },
      { type: "---" },
      { type: "-!!" },
    ]);
  });

  it("aligns unmarked lyric text to chord columns", () => {
    const lyrics = parseLyrics("[V]\n.G     D\nA line after chord");
    expect(lyrics[1]).toEqual({
      type: ".",
      chords: [{ chord: "G", width: 6 }, { chord: "D" }],
      lyrics: [{ parts: ["A line", " after chord"] }],
    });
    expect(
      toChordPro(
        parse(
          "<song><lyrics>[V]\n.G     D\nA line after chord</lyrics></song>",
        ),
      ).lines,
    ).toContainEqual(
      expect.objectContaining({
        type: "lyrics",
        raw: "[G]A line[D] after chord",
      }),
    );
  });
});

describe("OpenSong formatting", () => {
  it("round-trips explicit optional values without adding others", () => {
    const song: OpenSongSong = {
      capo: 2,
      capo_print: false,
      lyrics: [
        { type: "[", name: "V" },
        { type: ".", lyrics: [{ parts: ["A line"] }] },
      ],
    };
    expect(parse(format(song))).toEqual(song);
    const unprintedCapo = parse("<song><capo>2</capo></song>");
    expect(parse(format(unprintedCapo))).toEqual(unprintedCapo);
  });
});
