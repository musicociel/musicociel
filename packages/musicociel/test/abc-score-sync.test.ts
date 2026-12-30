import { describe, expect, it } from "vitest";
import {
  abcScoreAnchorOverlapsSystem,
  abcScoreSectionPageMapping,
  abcScoreSectionsAtPosition,
  abcScoreSlideAnchors,
} from "../src/core/abc-score-sync.js";

const verseSource = `X:1
K:C
C D |
w:one two
w:un deux
`;

describe("abcScoreSlideAnchors", () => {
  it("maps slide line ranges to deterministic music anchors", () => {
    const anchors = abcScoreSlideAnchors(verseSource, [
      { section: 0, lineStart: 0, lineEnd: 0 },
      { section: 1, lineStart: 1, lineEnd: 1 },
    ]);
    expect(anchors).toHaveLength(2);
    expect(anchors[0]).toMatchObject({
      section: 0,
      lineIndex: 0,
      anchor: {
        kind: "music",
        tuneIndex: 0,
        startChar: 8,
        endChar: 11,
        lyricIndex: 0,
      },
    });
    expect(anchors[1]).toMatchObject({
      section: 1,
      lineIndex: 1,
      anchor: {
        kind: "music",
        tuneIndex: 0,
        startChar: 8,
        endChar: 11,
        lyricIndex: 1,
      },
    });
  });

  it("distinguishes lyric verses but keeps shared notes ambiguous", () => {
    const anchors = abcScoreSlideAnchors(verseSource, [
      { section: 0, lineStart: 0, lineEnd: 0 },
      { section: 1, lineStart: 1, lineEnd: 1 },
    ]);
    const position = { tuneIndex: 0, startChar: 8, endChar: 9 };
    expect(abcScoreSectionsAtPosition(anchors, position)).toEqual([0, 1]);
    expect(abcScoreSectionsAtPosition(anchors, position, 0)).toEqual([0]);
    expect(abcScoreSectionsAtPosition(anchors, position, 1)).toEqual([1]);
  });

  it("collects every page overlapped by a slide", () => {
    const anchors = abcScoreSlideAnchors(verseSource, [
      { section: 0, lineStart: 0, lineEnd: 0 },
    ]);
    const mapping = abcScoreSectionPageMapping(
      anchors,
      [
        { start: 8, end: 10 },
        { start: 10, end: 12 },
      ],
      [3, 4],
    );
    expect(mapping.pages[0]).toEqual([3, 4]);
    expect(mapping.firstPages[0]).toBe(3);
  });

  it("matches disjoint per-voice system parts without broadening the primary range", () => {
    const anchor = {
      kind: "music" as const,
      tuneIndex: 0,
      startChar: 100,
      endChar: 110,
      firstEventIndex: 0,
      lastEventIndex: 0,
    };
    const system = {
      start: 8,
      end: 11,
      parts: [
        { start: 8, end: 11 },
        { start: 100, end: 110 },
      ],
    };
    expect(abcScoreAnchorOverlapsSystem(anchor, system)).toBe(true);
    expect(abcScoreAnchorOverlapsSystem(anchor, { start: 8, end: 11 })).toBe(
      false,
    );
  });

  it("does not create page mappings for unrelated systems", () => {
    const anchors = abcScoreSlideAnchors(verseSource, [
      { section: 0, lineStart: 0, lineEnd: 0 },
    ]);
    const mapping = abcScoreSectionPageMapping(
      anchors,
      [{ start: 20, end: 30 }],
      [0],
    );
    expect(mapping.pages[0]).toBeUndefined();
    expect(mapping.firstPages[0]).toBeUndefined();
  });

  it("normalizes multi-tune anchors to tune-relative positions", () => {
    const anchors = abcScoreSlideAnchors(
      `X:1
K:C
C D |
w:one two
X:2
K:C
E F |
w:three four
`,
      [
        { section: 0, lineStart: 0, lineEnd: 0 },
        { section: 1, lineStart: 1, lineEnd: 1 },
      ],
    );
    expect(anchors).toHaveLength(2);
    expect(anchors[0]?.anchor).toMatchObject({
      tuneIndex: 0,
      startChar: 8,
      endChar: 11,
    });
    expect(anchors[1]?.anchor).toMatchObject({
      tuneIndex: 1,
      startChar: 8,
      endChar: 11,
    });
  });

  it("keeps repeated lyrics distinct by their music positions", () => {
    const anchors = abcScoreSlideAnchors(
      `X:1
K:C
C D |
w:same words
E F |
w:same words
`,
      [
        { section: 0, lineStart: 0, lineEnd: 0 },
        { section: 1, lineStart: 1, lineEnd: 1 },
      ],
    );
    const first = anchors[0]?.anchor;
    const second = anchors[1]?.anchor;
    expect(first).toMatchObject({ kind: "music", startChar: 8 });
    expect(second).toMatchObject({ kind: "music" });
    if (first?.kind !== "music" || second?.kind !== "music")
      throw new Error("Expected music anchors");
    expect(second.startChar).toBeGreaterThan(first.endChar);
    expect(
      abcScoreSectionsAtPosition(anchors, {
        tuneIndex: 0,
        startChar: first.startChar,
        endChar: first.startChar + 1,
      }),
    ).toEqual([0]);
    expect(
      abcScoreSectionsAtPosition(anchors, {
        tuneIndex: 0,
        startChar: second.startChar,
        endChar: second.startChar + 1,
      }),
    ).toEqual([1]);
  });

  it("maps chord-only music as an instrumental candidate", () => {
    const anchors = abcScoreSlideAnchors(
      `X:1
K:C
"C"C "G"D |
`,
      [{ section: 0, lineStart: 0, lineEnd: 0 }],
    );
    const position = { tuneIndex: 0, startChar: 8, endChar: 12 };
    expect(anchors[0]?.anchor).toMatchObject({ kind: "music" });
    expect(anchors[0]?.anchor).not.toHaveProperty("lyricIndex");
    expect(abcScoreSectionsAtPosition(anchors, position, null)).toEqual([0]);
    expect(abcScoreSectionsAtPosition(anchors, position, 0)).toEqual([]);
  });

  it("maps end words to their rendered end-word system", () => {
    const anchors = abcScoreSlideAnchors(
      `X:1
K:C
C D |
w:one two
W:Ending
`,
      [{ section: 0, lineStart: 1, lineEnd: 1 }],
    );
    expect(anchors[0]?.anchor).toMatchObject({
      kind: "endWords",
      endWordIndex: 0,
    });
    const mapping = abcScoreSectionPageMapping(
      anchors,
      [
        { start: 8, end: 11 },
        { start: 11, end: 11, endWordStart: 0, endWordEnd: 1 },
      ],
      [0, 2],
    );
    expect(mapping.pages[0]).toEqual([2]);
    expect(mapping.firstPages[0]).toBe(2);
  });
});
