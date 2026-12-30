import { readFileSync } from "node:fs";
import { transposeChord } from "@musicociel/chords";
import { describe, expect, it } from "vitest";
import {
  balancedChunks,
  format,
  headerComments,
  metadata,
  parse,
  sectionLines,
  sectionRawContent,
  sections,
  transpose,
  transposeGridLine,
} from "../src/index.js";

const fixtures = [
  "environment.cho",
  "mixed.cho",
  "paragraphs.cho",
  "standalone-comments.cho",
  "lumiere-du-matin.chordpro",
];

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

describe("ChordPro", () => {
  it.each([
    "",
    "{title: Amazing Grace}\r\n# preserved comment\r\n\r\n[G]Amazing [D]grace\n",
    '{unknown:   value }\n{start_of_verse label="Verse 1"}\n[Am7/G]line\n{end_of_verse}\n',
    "  {x_custom: keep exactly}  \nplain text",
  ])("round-trips exact input", (source) => {
    expect(format(parse(source))).toBe(source);
  });

  it("does not add a phantom line after a trailing newline", () => {
    for (const source of ["line", "line\n", "line\n\n"]) {
      const song = parse(source);
      expect(song.lines).toHaveLength(source === "line\n\n" ? 2 : 1);
      expect(format(song)).toBe(source);
    }
  });

  it("ends an unclosed section on the last real line", () => {
    const openSection = parse("{start_of_verse}\nline\n");
    expect(sections(openSection)).toMatchObject([
      { type: "verse", startLine: 0, endLine: 1 },
    ]);
  });

  it("balances chunks with remainder lines at the beginning", () => {
    expect(balancedChunks(7, 2)).toEqual([4, 3]);
    expect(balancedChunks(11, 3)).toEqual([4, 4, 3]);
    expect(balancedChunks(3, 5)).toEqual([1, 1, 1]);
    expect(balancedChunks(7, 0)).toEqual([]);
  });

  it("splits long sections with labels and comments kept at part boundaries", () => {
    const source = [
      '{start_of_verse label="Verse A"}',
      "{c: opening cue}",
      "First verse line",
      "Second verse line",
      "Third verse line",
      "Fourth verse line",
      "{c: next part cue}",
      "Fifth verse line",
      "Sixth verse line",
      "Seventh verse line",
      "{c: trailing cue}",
      "{end_of_verse}",
      "{start_of_grid}",
      "| Grid 1 |",
      "| Grid 2 |",
      "| Grid 3 |",
      "| Grid 4 |",
      "| Grid 5 |",
      "| Grid 6 |",
      "| Grid 7 |",
      "{end_of_grid}",
      "{start_of_tab}",
      "Tab line 1",
      "Tab line 2",
      "Tab line 3",
      "Tab line 4",
      "Tab line 5",
      "Tab line 6",
      "Tab line 7",
      "{end_of_tab}",
    ].join("\n");
    const song = parse(source);
    const split = sections(song, { maxLines: 5 });

    expect(split).toMatchObject([
      { index: 0, type: "verse", label: "Verse A", startLine: 0, endLine: 5 },
      { index: 1, type: "verse", continued: true, startLine: 6, endLine: 11 },
      { index: 2, type: "grid", startLine: 12, endLine: 20 },
      { index: 3, type: "tab", startLine: 21, endLine: 29 },
    ]);
    expect(split[1]?.label).toBeUndefined();
    expect(sectionLines(song, split[1]!).map(({ raw }) => raw)).toEqual([
      "{c: next part cue}",
      "Fifth verse line",
      "Sixth verse line",
      "Seventh verse line",
      "{c: trailing cue}",
      "{end_of_verse}",
    ]);
    expect(split.map(({ index }) => index)).toEqual([0, 1, 2, 3]);
    expect(sections(song, { maxLines: 0 })).toEqual(sections(song));
    expect(sections(song)).toHaveLength(3);
  });

  it("keeps chord-only rows with lyric-bearing split parts", () => {
    const song = parse(
      [
        "{start_of_verse}",
        "[G]",
        "[C]",
        "[D]",
        "[Em]",
        "[Am]",
        "First lyric line",
        "Second lyric line",
        "Third lyric line",
        "Fourth lyric line",
        "Fifth lyric line",
        "Sixth lyric line",
        "{end_of_verse}",
      ].join("\n"),
    );
    const split = sections(song, { maxLines: 5 });

    expect(split).toHaveLength(2);
    expect(
      split.map(({ startLine, endLine }) =>
        song.lines
          .slice(startLine, endLine + 1)
          .some(
            (line) =>
              line.type === "lyrics" &&
              line.segments?.some((segment) => segment.lyrics.trim()),
          ),
      ),
    ).toEqual([true, true]);
  });

  it("extracts metadata and stable sections", () => {
    const song = parse("{title: Song}\n{sov}\nlyrics\n{eov}\n{comment: Intro}");
    expect(metadata(song).title).toBe("Song");
    expect(
      sections(song).map(({ index, type, label }) => ({ index, type, label })),
    ).toEqual([
      { index: 0, type: "verse", label: undefined },
      { index: 1, type: "comment", label: "Intro" },
    ]);
  });

  for (const name of fixtures) {
    it(`round-trips and snapshots sections for ${name}`, () => {
      const source = fixture(name);
      const song = parse(source);
      expect(format(song)).toBe(source);
      expect(
        sections(song).map(
          ({ index, type, label, continued, startLine, endLine }) => ({
            index,
            type,
            ...(label ? { label } : {}),
            ...(continued ? { continued } : {}),
            startLine,
            endLine,
          }),
        ),
      ).toMatchSnapshot();
    });
  }

  it("keeps comments inside environments and groups labeled paragraphs", () => {
    const song = parse(fixture("environment.cho"));
    const environment = sections(song);
    expect(environment).toMatchObject([
      { index: 0, type: "verse", label: "Verse 1" },
      { index: 1, type: "chorus" },
    ]);
    expect(sectionLines(song, environment[0]!)[0]?.raw).toBe(
      '{start_of_verse label="Verse 1"}',
    );
    expect(sectionLines(song, environment[0]!).at(-1)?.raw).toBe(
      "{end_of_verse}",
    );
    expect(sectionLines(song, environment[0]!).map(({ raw }) => raw)).toContain(
      "{comment: Take a breath}",
    );

    const paragraphs = sections(parse(fixture("paragraphs.cho")));
    expect(paragraphs.map(({ type, label }) => ({ type, label }))).toEqual([
      { type: "paragraph", label: "Verse 1" },
      { type: "paragraph", label: "Chorus" },
      { type: "paragraph", label: "Bridge" },
    ]);
  });

  it("extracts leading header comments without creating comment sections", () => {
    const song = parse(fixture("standalone-comments.cho"));
    expect(headerComments(song)).toEqual(["Intro spoken"]);
    expect(sections(song)).toMatchObject([
      { type: "paragraph" },
      { type: "comment", label: "Production note" },
      { type: "paragraph", label: "Verse" },
    ]);
    expect(
      headerComments(parse("{comment: Spoken intro}\n\n[C]First verse\n")),
    ).toEqual(["Spoken intro"]);
    expect(
      sections(parse("{comment: Spoken intro}\n\n[C]First verse\n")),
    ).toMatchObject([{ type: "paragraph" }]);
  });

  it("recognizes all comment aliases and CRLF paragraph boundaries", () => {
    for (const directive of [
      "comment",
      "c",
      "ci",
      "cb",
      "comment_italic",
      "comment_box",
    ]) {
      expect(sections(parse(`{${directive}: Label}\n[C]Lyrics`))).toMatchObject(
        [{ type: "paragraph", label: "Label" }],
      );
    }
    const source = fixture("paragraphs.cho").replace(/\r?\n/g, "\r\n");
    const song = parse(source);
    expect(format(song)).toBe(source);
    expect(sections(song).map(({ type, label }) => ({ type, label }))).toEqual([
      { type: "paragraph", label: "Verse 1" },
      { type: "paragraph", label: "Chorus" },
      { type: "paragraph", label: "Bridge" },
    ]);
  });

  it("uses adjacent comments as section labels and returns other leading comments", () => {
    const song = parse(
      [
        "{c: © Copyright}",
        "{c: musicociel.invalid}",
        "{key: A}",
        "",
        "{c: Strophe 1a}",
        "",
        "{start_of_verse}",
        "[A]Bien a[F#m]vant",
        "{end_of_verse}",
        "{c: Ignored label}",
        "",
        "{start_of_chorus label=Refrain}",
        "Lumière douce",
        "{end_of_chorus}",
      ].join("\n"),
    );

    expect(headerComments(song)).toEqual(["© Copyright", "musicociel.invalid"]);
    expect(sections(song)).toMatchObject([
      { index: 0, type: "verse", label: "Strophe 1a" },
      { index: 1, type: "chorus", label: "Refrain" },
    ]);
  });

  it("keeps each closing cue and uses the last cue as the next section label", () => {
    const cues = sections(
      parse(
        [
          "{start_of_verse}",
          "[C]Verse text",
          "",
          "{c: A}",
          "",
          "{c: B}",
          "",
          "{c: C}",
        ].join("\n"),
      ),
    );
    expect(cues).toMatchObject([
      { type: "verse" },
      { type: "verse", label: "A", continued: true },
      { type: "verse", label: "B", continued: true },
      { type: "verse", label: "C", continued: true },
    ]);

    const labeledCue = sections(
      parse(
        [
          "{start_of_verse}",
          "[C]Verse text",
          "",
          "{c: Next section}",
          "",
          "{start_of_chorus}",
          "[G]Chorus text",
          "{end_of_chorus}",
        ].join("\n"),
      ),
    );
    expect(labeledCue).toMatchObject([
      { type: "verse" },
      { type: "chorus", label: "Next section" },
    ]);
  });

  it.each([
    {
      name: "leading header comments",
      source: [
        "{comment: © Copyright}",
        "{comment: musicociel.invalid}",
        "{key: A}",
        "",
        '{start_of_verse label="Verse 1"}',
        "[C]Text",
        "{end_of_verse}",
      ].join("\n"),
      headers: ["© Copyright", "musicociel.invalid"],
      expected: [{ type: "verse", label: "Verse 1" }],
    },
    {
      name: "a comment label before a section start",
      source: [
        "{c: Strophe 1a}",
        "",
        "{start_of_verse}",
        "[C]Text",
        "{end_of_verse}",
      ].join("\n"),
      headers: [],
      expected: [{ type: "verse", label: "Strophe 1a" }],
    },
    {
      name: "a labeled verse that starts with a cue and blank line",
      source: [
        "{start_of_verse: Refrain A}",
        "{c: cue}",
        "",
        "[G]Lyrics",
        "{end_of_verse}",
      ].join("\n"),
      headers: [],
      expected: [{ type: "verse", label: "Refrain A" }],
    },
    {
      name: "several trailing cues after a verse",
      source: [
        "{start_of_verse}",
        "[C]Verse text",
        "",
        "{c: A}",
        "",
        "{c: B}",
        "",
        "{c: C}",
      ].join("\n"),
      headers: [],
      expected: [
        { type: "verse" },
        { type: "verse", label: "A", continued: true },
        { type: "verse", label: "B", continued: true },
        { type: "verse", label: "C", continued: true },
      ],
    },
    {
      name: "a blank split inside a verse",
      source: [
        '{start_of_verse label="Verse 1"}',
        "[C]First part",
        "",
        "[G]Second part",
        "{end_of_verse}",
      ].join("\n"),
      headers: [],
      expected: [
        { type: "verse", label: "Verse 1" },
        { type: "verse", continued: true },
      ],
    },
    {
      name: "grid and tab blocks are not split by blanks",
      source: [
        "{start_of_grid}",
        "| C |",
        "",
        "| G |",
        "{end_of_grid}",
        "{start_of_tab}",
        "TAB",
        "",
        "TAB",
        "{end_of_tab}",
      ].join("\n"),
      headers: [],
      expected: [{ type: "grid" }, { type: "tab" }],
    },
  ])("applies section cue rules for $name", ({ source, headers, expected }) => {
    const song = parse(source);
    expect(headerComments(song)).toEqual(headers);
    expect(
      sections(song).map(({ type, label, continued }) => ({
        type,
        ...(label ? { label } : {}),
        ...(continued ? { continued: true } : {}),
      })),
    ).toEqual(expected);
  });

  it("splits empty-line-delimited environments except grids and tabs", () => {
    const song = parse(
      [
        '{start_of_verse label="Verse 1"}',
        "[C]First part",
        "",
        "",
        "[D]Second part",
        "",
        "{end_of_verse}",
        "{start_of_grid}",
        "| C |",
        "",
        "| G |",
        "{end_of_grid}",
        "{start_of_tab}",
        "TAB",
        "",
        "TAB",
        "{end_of_tab}",
      ].join("\n"),
    );

    expect(sections(song)).toMatchObject([
      { index: 0, type: "verse", label: "Verse 1" },
      { index: 1, type: "verse", continued: true },
      { index: 2, type: "grid" },
      { index: 3, type: "tab" },
    ]);
    expect(sections(song).map(({ type }) => type)).toEqual([
      "verse",
      "verse",
      "grid",
      "tab",
    ]);
  });

  it("uses comment-only continuations as labels instead of empty sections", () => {
    const song = parse(
      [
        '{start_of_verse label="Verse"}',
        "[C]First part",
        "",
        "{comment: Middle note}",
        "",
        "[G]Second part",
        "",
        "{c: Final note}",
        "{end_of_verse}",
      ].join("\n"),
    );

    expect(sections(song)).toMatchObject([
      { index: 0, type: "verse", label: "Verse" },
      {
        index: 1,
        type: "verse",
        label: "Middle note",
        continued: true,
      },
      {
        index: 2,
        type: "verse",
        label: "Final note",
        continued: true,
      },
    ]);
  });

  it("uses a leading comment-only segment as the unlabeled block label", () => {
    const song = parse(
      [
        "{start_of_verse}",
        "{c: Cue}",
        "",
        "[C]Lyrics",
        "{end_of_verse}",
        "{start_of_verse}",
        "[G]Next verse",
        "{end_of_verse}",
      ].join("\n"),
    );
    const songSections = sections(song);

    expect(songSections).toMatchObject([
      { index: 0, type: "verse", label: "Cue" },
      { index: 1, type: "verse" },
    ]);
    expect(songSections[0]?.continued).toBeUndefined();
  });

  it("joins non-displayable directives to the following section", () => {
    const song = parse(
      [
        "{start_of_verse}",
        "{key: C}",
        "{capo: 2}",
        "",
        "[C]Lyrics",
        "{end_of_verse}",
      ].join("\n"),
    );
    const songSections = sections(song);

    expect(songSections).toMatchObject([{ index: 0, type: "verse" }]);
    expect(songSections).toHaveLength(1);
    expect(sectionLines(song, songSections[0]!).map(({ raw }) => raw)).toEqual([
      "{start_of_verse}",
      "{key: C}",
      "{capo: 2}",
      "",
      "[C]Lyrics",
      "{end_of_verse}",
    ]);
  });

  it("joins non-displayable continuation directives to the following section", () => {
    const song = parse(
      [
        "{start_of_verse}",
        "[C]First part",
        "",
        "{key: D}",
        "",
        "[G]Second part",
        "{end_of_verse}",
      ].join("\n"),
    );
    const songSections = sections(song);

    expect(songSections).toMatchObject([
      { index: 0, type: "verse" },
      { index: 1, type: "verse", continued: true },
    ]);
    expect(songSections).toHaveLength(2);
    expect(sectionLines(song, songSections[1]!).map(({ raw }) => raw)).toEqual([
      "{key: D}",
      "",
      "[G]Second part",
      "{end_of_verse}",
    ]);
  });

  it("keeps a metadata-only block as an empty section", () => {
    const song = parse(
      ["{start_of_verse}", "{key: C}", "{end_of_verse}"].join("\n"),
    );

    expect(sections(song)).toMatchObject([{ index: 0, type: "verse" }]);
    expect(sections(song)).toHaveLength(1);
  });

  it.each([false, true])(
    "keeps a trailing comment-only continuation with trailing blank line %s",
    (trailingBlankLine) => {
      const source = [
        '{start_of_verse label="Verse"}',
        "[C]First part",
        "",
        "{comment: Final note}",
        ...(trailingBlankLine ? [""] : []),
        "{end_of_verse}",
      ].join("\n");
      const song = parse(source);
      const songSections = sections(song);

      expect(songSections).toMatchObject([
        { index: 0, type: "verse", label: "Verse" },
        {
          index: 1,
          type: "verse",
          label: "Final note",
          continued: true,
        },
      ]);
      const finalSection = songSections[1]!;
      expect(
        song.lines
          .slice(finalSection.startLine, finalSection.endLine + 1)
          .map((line) => line.raw),
      ).toContain("{comment: Final note}");
    },
  );

  it.each(["# hidden after the note", "{key: C}"])(
    "keeps a trailing comment-only continuation before non-displayable content %s",
    (hiddenLine) => {
      const source = [
        '{start_of_verse label="Verse"}',
        "[C]First part",
        "",
        "{comment: Final note}",
        "",
        hiddenLine,
        "{end_of_verse}",
      ].join("\n");
      const song = parse(source);
      const songSections = sections(song);

      expect(songSections).toMatchObject([
        { index: 0, type: "verse", label: "Verse" },
        {
          index: 1,
          type: "verse",
          label: "Final note",
          continued: true,
        },
      ]);
    },
  );

  it("drops hash-comment-only continuation segments", () => {
    const song = parse(
      [
        '{start_of_verse label="Verse"}',
        "[C]First part",
        "",
        "# hidden middle note",
        "",
        "[G]Second part",
        "",
        "# hidden final note",
        "{end_of_verse}",
      ].join("\n"),
    );

    const songSections = sections(song);
    expect(songSections).toHaveLength(2);
    expect(songSections).toMatchObject([
      { index: 0, type: "verse", label: "Verse" },
      { index: 1, type: "verse", continued: true },
    ]);
    expect(songSections.map(({ label }) => label)).toEqual([
      "Verse",
      undefined,
    ]);
  });

  it("drops a hash-comment-only first segment inside a block", () => {
    const song = parse(
      [
        "{start_of_verse}",
        "# hidden note",
        "",
        "[C]Visible part",
        "{end_of_verse}",
      ].join("\n"),
    );

    const songSections = sections(song);
    expect(songSections).toHaveLength(1);
    expect(songSections).toMatchObject([{ index: 0, type: "verse" }]);
    expect(songSections[0]?.continued).toBeUndefined();
    expect(songSections[0]?.label).toBeUndefined();
  });

  it("uses only comment directive text when hash comments share a segment", () => {
    const song = parse(
      [
        '{start_of_verse label="Verse"}',
        "[C]First part",
        "",
        "# hidden before",
        "{comment: Visible note}",
        "# hidden after",
        "",
        "[G]Second part",
        "{end_of_verse}",
      ].join("\n"),
    );

    expect(sections(song).map(({ label }) => label)).toEqual([
      "Verse",
      "Visible note",
    ]);
  });

  it("reads meta directives and transposes key but not capo", () => {
    const song = parse(
      "{key: C}\n{capo: 2}\n{meta: tempo 96}\n{meta: title New Song}\n[C]Song\n",
    );
    expect(metadata(song)).toMatchObject({
      key: "C",
      capo: 2,
      tempo: 96,
      title: "New Song",
    });
    const transposed = transpose(song, 2);
    expect(format(transposed)).toBe(
      "{key: D}\n{capo: 2}\n{meta: tempo 96}\n{meta: title New Song}\n[D]Song\n",
    );
    expect(metadata(transposed).key).toBe("D");
  });

  it("transposes key directives with colon and whitespace separators", () => {
    expect(format(transpose(parse("{key: C}\n"), 2))).toBe("{key: D}\n");
    expect(format(transpose(parse("{key C}\n"), 2))).toBe("{key D}\n");
  });

  it("transposes key metadata with colon and whitespace separators", () => {
    for (const [source, expected] of [
      ["{meta: key C}\n", "{meta: key D}\n"],
      ["{meta key C}\n", "{meta key D}\n"],
    ]) {
      const transposed = transpose(parse(source), 2);
      expect(format(transposed)).toBe(expected);
      expect(metadata(transposed).key).toBe("D");
    }
  });

  it("normalizes colon-suffixed meta names for metadata and transposition", () => {
    for (const [source, expected] of [
      ["{meta: key: C}\n", "{meta: key: D}\n"],
      ["{meta key: C}\n", "{meta key: D}\n"],
      ["{meta: key:C}\n", "{meta: key:D}\n"],
    ]) {
      const song = parse(source);
      expect(metadata(song).key).toBe("C");
      const transposed = transpose(song, 2);
      expect(format(transposed)).toBe(expected);
      expect(metadata(transposed).key).toBe("D");
    }
  });

  it("parses meta keys with spaces around their colon", () => {
    const song = parse("{meta: key : C}\n");
    expect(metadata(song).key).toBe("C");
    const transposed = transpose(song, 2);
    expect(format(transposed)).toBe("{meta: key : D}\n");
    expect(metadata(transposed).key).toBe("D");
  });

  it("transposes chord tokens without changing lyrics or whitespace", () => {
    const song = parse("[C]Hello [G7]world\n");
    expect(format(transpose(song, 2))).toBe("[D]Hello [A7]world\n");
  });

  it("preserves escaped characters in chord tokens while transposing", () => {
    expect(format(transpose(parse("[a\\]b]word [C]x"), 2))).toBe(
      "[a\\]b]word [D]x",
    );
  });

  it("treats escaped brackets as literal lyrics when parsing and transposing", () => {
    const source = "Say \\[x\\] and [C]stay\n";
    const song = parse(source);

    expect(song.lines[0]).toMatchObject({
      raw: "Say \\[x\\] and [C]stay",
      segments: [{ lyrics: "Say [x] and " }, { chord: "C", lyrics: "stay" }],
    });
    expect(format(song)).toBe(source);
    expect(format(transpose(song, 2))).toBe("Say \\[x\\] and [D]stay\n");
  });

  it("unescapes literal characters while transposing only unescaped chords", () => {
    const source =
      "a\\\\b \\[x\\] [C]word\n\\#not a comment\n\\{not: directive}";
    const song = parse(source);

    expect(song.lines[0]).toMatchObject({
      type: "lyrics",
      segments: [{ lyrics: "a\\b [x] " }, { chord: "C", lyrics: "word" }],
    });
    expect(song.lines[1]).toMatchObject({
      type: "lyrics",
      segments: [{ lyrics: "#not a comment" }],
    });
    expect(song.lines[2]).toMatchObject({
      type: "lyrics",
      segments: [{ lyrics: "{not: directive}" }],
    });
    expect(format(song)).toBe(source);
    expect(format(transpose(song, 2))).toBe(
      "a\\\\b \\[x\\] [D]word\n\\#not a comment\n\\{not: directive}",
    );
  });

  it("transposes chords with parenthesized qualities", () => {
    const song = parse("[C(maj7)]Hello [C7(+5)]world\n");
    expect(format(transpose(song, 2))).toBe("[D(maj7)]Hello [D7(+5)]world\n");
  });

  it("transposes unbracketed chords in grid blocks and preserves notation", () => {
    const source = "{sog}\n| C . G . | Am . F . | x2 / |: :| ||\n{eog}\n";
    expect(format(transpose(parse(source), 2))).toBe(
      "{sog}\n| D . A . | Bm . G . | x2 / |: :| ||\n{eog}\n",
    );
  });

  it("transposes grid blocks with long and mixed directive aliases", () => {
    for (const [source, expected] of [
      [
        "{begin_grid}\n| C . F . |\n{end_grid}\n",
        "{begin_grid}\n| D . G . |\n{end_grid}\n",
      ],
      ["{sog}\n| C . F . |\n{end_grid}\n", "{sog}\n| D . G . |\n{end_grid}\n"],
    ]) {
      expect(format(transpose(parse(source), 2))).toBe(expected);
    }
  });

  it("transposes tokens in a grid line while preserving its spacing", () => {
    expect(
      transposeGridLine("|  C7(b9, #11)   . F |", (token) =>
        transposeChord(token, 2),
      ),
    ).toBe("|  D7(b9, #11)   . G |");
  });

  it.each([
    ["| C . G . |", "| D . A . |"],
    ["|C . G .|", "|D . A .|"],
    ["|:Am . . .:|", "|:Bm . . .:|"],
    ["||Em|", "||F#m|"],
    ["| C G | A tempo", "| D A | A tempo"],
    ["Intro | C . | G . |", "Intro | D . | A . |"],
    ["C . G", "D . A"],
  ])("transposes grid chords beside barlines: %s", (source, expected) => {
    expect(transposeGridLine(source, (token) => transposeChord(token, 2))).toBe(
      expected,
    );
  });

  it("keeps internal spaces in grid chord qualities while transposing", () => {
    const source = "{sog}\n| C7(b9, #11) . F . |\n{eog}\n";
    expect(format(transpose(parse(source), 2))).toBe(
      "{sog}\n| D7(b9, #11) . G . |\n{eog}\n",
    );
  });

  it("leaves prose in chord brackets untouched while transposing chords", () => {
    const song = parse(
      "[Break] [Bridge] [Coda] [A] [Am7b5] [Cmaj7] [Csus4] [C7(#9)] [Cadd9] [C°7] [Cm/Eb]\n",
    );
    expect(format(transpose(song, 2))).toBe(
      "[Break] [Bridge] [Coda] [B] [Bm7b5] [Dmaj7] [Dsus4] [D7(#9)] [Dadd9] [D°7] [Dm/F]\n",
    );
  });

  it.each([
    [
      "[G][C]",
      [
        { chord: "G", lyrics: "" },
        { chord: "C", lyrics: "" },
      ],
    ],
    ["text [G]", [{ lyrics: "text " }, { chord: "G", lyrics: "" }]],
    ["[G]", [{ chord: "G", lyrics: "" }]],
  ])("preserves chord-only segments in %s", (source, segments) => {
    const song = parse(source);
    expect(song.lines[0]).toMatchObject({ segments });
    expect(format(song)).toBe(source);
  });

  it("segments a trailing chord and adjacent chords before lyrics", () => {
    expect(parse("Hello [G]").lines[0]).toMatchObject({
      segments: [{ lyrics: "Hello " }, { chord: "G", lyrics: "" }],
    });
    expect(parse("[G][C]x").lines[0]).toMatchObject({
      segments: [
        { chord: "G", lyrics: "" },
        { chord: "C", lyrics: "x" },
      ],
    });
  });

  it("refreshes lyric segments after transposition", () => {
    const transposed = transpose(parse("[C]Hello [G7]world\n"), 2);
    expect(transposed.lines[0]).toMatchObject({
      segments: [
        { chord: "D", lyrics: "Hello " },
        { chord: "A7", lyrics: "world" },
      ],
    });
  });

  it.each([
    ["[C]C", 2, "[D]C"],
    ["[Bb]Bb", 1, "[B]Bb"],
    ["[Am/G]Am", -2, "[Gm/F]Am"],
  ])("transposes a table of chord symbols", (source, interval, expected) => {
    expect(format(transpose(parse(source), interval))).toBe(expected);
  });

  it("extracts arbitrary start_of_x sections", () => {
    expect(
      sections(parse("{start_of_custom label=Tag}\nline\n{end_of_custom}")),
    ).toMatchObject([{ index: 0, type: "custom", label: "Tag" }]);
  });

  it("parses directive names with digits", () => {
    const song = parse("{start_of_verse2}\nLyrics\n{end_of_verse2}\n");
    expect(song.lines[0]).toMatchObject({
      type: "directive",
      name: "start_of_verse2",
      args: "",
    });
    expect(sections(song)).toMatchObject([{ type: "verse2" }]);
  });

  it("preserves {start_of_abc} blocks verbatim without splitting or mangling on transpose", () => {
    const source = [
      "{title: Mixed Song}",
      "{key: G}",
      "",
      '{start_of_abc: label="Intro"}',
      "X:1",
      "M:4/4",
      "K:G",
      "% comment",
      '|: "G"[GBd]2 {g}B2 | [K:D] "C"c2 A2 :|',
      "# not a chordpro comment",
      "",
      "w: A-ma-zing grace",
      "{end_of_abc}",
      "",
      "{start_of_verse: Verse 1}",
      "[G]Amazing [C]grace",
      "{end_of_verse}",
      "",
    ].join("\n");
    const song = parse(source);
    expect(format(song)).toBe(source);

    const parsedSections = sections(song, { maxLines: 2 });
    expect(parsedSections).toMatchObject([
      { index: 0, type: "abc", label: "Intro", startLine: 3, endLine: 12 },
      { index: 1, type: "verse", label: "Verse 1", startLine: 14, endLine: 16 },
    ]);

    expect(sectionRawContent(song, parsedSections[0]!)).toBe(
      [
        "X:1",
        "M:4/4",
        "K:G",
        "% comment",
        '|: "G"[GBd]2 {g}B2 | [K:D] "C"c2 A2 :|',
        "# not a chordpro comment",
        "",
        "w: A-ma-zing grace",
      ].join("\n"),
    );

    const transposed = transpose(song, 2);
    expect(sectionRawContent(transposed, parsedSections[0]!)).toBe(
      sectionRawContent(song, parsedSections[0]!),
    );
    expect(format(transposed)).toContain("{key: A}");
    expect(format(transposed)).toContain("[A]Amazing [D]grace");
  });

  it("ignores non-label key=value attributes as section label", () => {
    const song = parse(
      "{start_of_abc: scale=0.8}\nX:1\nK:C\nC D E F|\n{end_of_abc}\n",
    );
    expect(sections(song)).toMatchObject([{ index: 0, type: "abc" }]);
    expect(sections(song)[0]?.label).toBeUndefined();
  });

  it("parses malformed directives with large whitespace without backtracking", () => {
    const padding = " ".repeat(10_000);
    expect(parse(`{key: ${padding}`).lines[0]?.type).toBe("lyrics");
    expect(parse(`{key: ${padding}}x`).lines[0]?.type).toBe("lyrics");
  }, 500);

  it("extracts sections from large attribute-only arguments without backtracking", () => {
    const args = `_=${'"" _='.repeat(2_000)}`;
    const song = parse(`{start_of_verse: ${args}}\nline\n{end_of_verse}`);
    expect(sections(song)[0]?.type).toBe("verse");
  }, 500);

  it("transposes manually supplied malformed key directives without backtracking", () => {
    const padding = " ".repeat(10_000);
    const keyLine = {
      type: "directive" as const,
      raw: `{key: ${padding}}x`,
      ending: "",
      args: "C",
      name: "key",
    };
    const metaLine = {
      type: "directive" as const,
      raw: `{meta: key ${padding}}x`,
      ending: "",
      args: "key C",
      name: "meta",
    };
    const transposed = transpose({ source: "", lines: [keyLine, metaLine] }, 2);
    expect(transposed.lines[0]?.raw).toBe(keyLine.raw);
    expect(transposed.lines[1]?.raw).toBe(metaLine.raw);
  }, 500);
});
