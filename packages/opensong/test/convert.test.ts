import { metadata, parse as parseChordPro } from "@musicociel/chordpro";
import { describe, expect, it } from "vitest";
import {
  chordProFromOpenSong,
  format,
  fromChordPro,
  parse,
  toChordPro,
} from "../src/index.js";

const source = `{title: Round Trip}
{artist: Ada}
{key: G}
{capo: 2}
{tempo: 90}
{time: 3/4}

{start_of_verse}
[G]Amazing [Gmaj7]a [C]grace
No chords here
{end_of_verse}

{soc}
[D][G]
{c: Softly}
{eoc}

A plain [Em]paragraph

{chorus}`;

function lyricLines(text: string) {
  return parseChordPro(text).lines.flatMap((line) =>
    line.type === "lyrics"
      ? [
          (line.segments ?? [])
            .map(
              (segment) =>
                `${segment.chord ? `[${segment.chord}]` : ""}${segment.lyrics.trimEnd()}`,
            )
            .join(""),
        ]
      : [],
  );
}

describe("fromChordPro", () => {
  it("round-trips metadata, chords, lyrics and sections without warnings", () => {
    const { xml, warnings } = fromChordPro(source);
    expect(warnings).toEqual([]);
    expect(parse(xml)).toMatchObject({
      title: "Round Trip",
      author: "Ada",
      key: "G",
      capo: 2,
      tempo: "90",
      timesig: "3/4",
    });
    const back = chordProFromOpenSong(xml);
    expect(back.warnings).toEqual([]);
    expect(metadata(parseChordPro(back.source))).toMatchObject({
      title: "Round Trip",
      artist: "Ada",
      key: "G",
      capo: 2,
      tempo: 90,
    });
    expect(lyricLines(back.source)).toEqual([
      "[G]Amazing[Gmaj7]a[C]grace",
      "No chords here",
      "[D][G]",
      "A plain[Em]paragraph",
      "[D][G]",
    ]);
    expect(back.source).toContain("{start_of_verse: V1}");
    expect(back.source).toContain("{comment: Softly}");
    expect(back.source).toMatch(/\{end_of_chorus\}\n\n?A plain/u);
  });

  it("keeps a lyric-only line apart from a preceding chord-only line", () => {
    const { xml } = fromChordPro("[C][G]\nwords\n");
    expect(lyricLines(toChordPro(parse(xml)).source)).toEqual([
      "[C][G]",
      "words",
    ]);
    expect(format(parse(xml))).toBe(xml);
  });

  it("reports what OpenSong cannot represent", () => {
    const { xml, warnings } = fromChordPro(`# private
{title: T}
{album: A}
{define: X frets 0}
{start_of_abc}
CDEF
{end_of_abc}
{sot}
e|--0--|
{eot}
{start_of_grid}
| C . . . |
{end_of_grid}
{start_of_verse: Intro}
[*Slow down]snake_case
{end_of_verse}
`);
    expect(
      Object.fromEntries(warnings.map(({ code, names }) => [code, names])),
    ).toEqual({
      comment: [],
      field: ["album"],
      directive: ["define"],
      block: ["abc", "tab", "grid"],
      section: ["Intro"],
      chord: ["*Slow down"],
      characters: [],
    });
    expect(parse(xml).lyrics).toEqual(
      expect.arrayContaining([
        { type: ";", content: "CDEF" },
        { type: ";", content: "e|--0--|" },
        { type: ";", content: "| C . . . |" },
        { type: "[", name: "Intro" },
      ]),
    );
  });

  it("reports what ChordPro cannot represent", () => {
    const { warnings } = chordProFromOpenSong(
      format({
        hymn_number: "12",
        presentation: ["V1"],
        lyrics: [{ type: "[", name: "V1" }, { type: "---" }],
      }),
    );
    expect(warnings).toEqual([
      { code: "field", names: ["hymn_number"] },
      { code: "presentation", names: [] },
      { code: "layout", names: [] },
    ]);
  });

  it("rejects invalid OpenSong", () => {
    expect(() => chordProFromOpenSong("<song>")).toThrow();
  });
});
