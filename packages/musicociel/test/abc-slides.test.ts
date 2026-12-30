import { describe, expect, it } from "vitest";
import { parse } from "@musicociel/chordpro";
import {
  abcLeadsheetSlideRanges,
  songSlideSections,
} from "../src/core/abc-slides.js";

const line = (lyrics: string, voice?: string) => ({
  segments: [{ lyrics }],
  ...(voice ? { voice } : {}),
});

describe("abcLeadsheetSlideRanges", () => {
  it("splits at empty lines and voice boundaries without dropping lyrics", () => {
    expect(
      abcLeadsheetSlideRanges(
        [
          line("one", "1"),
          line("two", "1"),
          { segments: [], empty: true, voice: "1" },
          line("three", "2"),
          line("four", "2"),
          line("five", "1"),
        ],
        5,
      ),
    ).toEqual([
      { start: 0, end: 1, lineCount: 2 },
      { start: 3, end: 4, lineCount: 2 },
      { start: 5, end: 5, lineCount: 1 },
    ]);
  });

  it("splits oversized groups into balanced max-line slides", () => {
    expect(
      abcLeadsheetSlideRanges(
        [line("one"), line("two"), line("three"), line("four"), line("five")],
        2,
      ),
    ).toEqual([
      { start: 0, end: 1, lineCount: 2 },
      { start: 2, end: 3, lineCount: 2 },
      { start: 4, end: 4, lineCount: 1 },
    ]);
  });
});

describe("songSlideSections", () => {
  it("indexes virtual ABC slides over the same source section", () => {
    const song = parse(`{start_of_abc}
X:1
K:C
V:1
C D |
w:one two
V:2
E F |
w:three four
{end_of_abc}
`);

    expect(songSlideSections(song, { maxLines: 5 })).toMatchObject([
      { index: 0, type: "abc", abcLineStart: 0, abcLineEnd: 0 },
      { index: 1, type: "abc", abcLineStart: 1, abcLineEnd: 1 },
    ]);
  });
});
