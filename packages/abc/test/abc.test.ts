import { describe, expect, it } from "vitest";
import {
  abcMetadata,
  abcToChordPro,
  extractAbcLeadsheet,
  extractAbcLyrics,
} from "../src/index.js";

const source = `X:1
T:Morning Melody
C:E2E Ensemble
M:4/4
L:1/4
Q:1/4=120
K:Bb
"Bb"B2 B2 | "F"c2 c2 |
w:Morn-ing light is break-ing
B4 z4 |
W:Final lyrics line
`;

describe("abcMetadata", () => {
  it("extracts basic tune metadata", () => {
    expect(abcMetadata(source)).toEqual({
      title: "Morning Melody",
      artist: "E2E Ensemble",
      key: "Bb",
      tempo: "120",
    });
  });

  it("recognizes minor keys without confusing modes for minor", () => {
    expect(abcMetadata("X:1\nK:Cm\nC4\n").key).toBe("Cm");
    expect(abcMetadata("X:1\nK:Cmix\nC4\n").key).toBe("C");
  });
});

describe("extractAbcLyrics", () => {
  it("extracts aligned and end lyrics", () => {
    expect(extractAbcLyrics(source)).toEqual([
      "Morning light is breaking",
      "Final lyrics line",
    ]);
  });
});

describe("extractAbcLeadsheet", () => {
  it("aligns chord annotations to lyric syllables by note position", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"C"C D E "G"F | "C"G4 |
w:Sing-ing through the light
`),
    ).toEqual([
      {
        segments: [
          { chord: "C", lyrics: "Singing through " },
          { chord: "G", lyrics: "the " },
          { chord: "C", lyrics: "light" },
        ],
      },
    ]);
  });

  it("ignores non-chord annotations and aligns across skipped rests", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"Allegro" "C"C z "G"D E |
w:la * la la
`),
    ).toEqual([
      {
        segments: [
          { chord: "C", lyrics: "la " },
          { chord: "G", lyrics: "la la" },
        ],
      },
    ]);
  });

  it("does not count rests as lyric anchors", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"C"C z "G"D E |
w:la la la
`),
    ).toEqual([
      {
        segments: [
          { chord: "C", lyrics: "la " },
          { chord: "G", lyrics: "la la" },
        ],
      },
    ]);
  });

  it("matches abcjs explicit-skip behavior across rests", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"C"C z "G"D E |
w:one * * two
`),
    ).toEqual([
      {
        segments: [
          { chord: "C", lyrics: "one " },
          { chord: "G", lyrics: "two" },
        ],
      },
    ]);
  });

  it("accepts latin and german chord spellings", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"Sol"C "H"D |
w:la la
`),
    ).toEqual([
      {
        segments: [
          { chord: "Sol", lyrics: "la " },
          { chord: "H", lyrics: "la" },
        ],
      },
    ]);
  });

  it("keeps chords from instrumental music rows as chord-only rows", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"C"C "G"D "F"E "C"F |
"G"G "C"A |
w:la la
`),
    ).toEqual([
      {
        segments: [
          { chord: "C", lyrics: "" },
          { chord: "G", lyrics: "" },
          { chord: "F", lyrics: "" },
          { chord: "C", lyrics: "" },
        ],
      },
      {
        segments: [
          { chord: "G", lyrics: "la " },
          { chord: "C", lyrics: "la" },
        ],
      },
    ]);
  });

  it("keeps words joined across trailing hyphens and skipped notes", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"C"C D E F |
w:Ag- * neau com-plet
`),
    ).toEqual([
      {
        segments: [{ chord: "C", lyrics: "Agneau complet" }],
      },
    ]);
  });

  it("splits lyric layout metadata at visible syllables while preserving chords", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"C"C z "G"D E F "F"G A |
%musicociel-lyrics {"paragraphBefore":false,"breaks":[{"at":2},{"at":4,"paragraph":true}]}
w:one * * two three four five
`),
    ).toEqual([
      {
        segments: [
          { chord: "C", lyrics: "one " },
          { chord: "G", lyrics: "two " },
        ],
      },
      {
        segments: [
          { chord: "G", lyrics: "three " },
          { chord: "F", lyrics: "four " },
        ],
      },
      { segments: [], empty: true },
      {
        segments: [{ chord: "F", lyrics: "five" }],
      },
    ]);
  });

  it("uses lyric layout metadata to paragraph-separate verses", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
C D |
%musicociel-lyrics {"paragraphBefore":false,"breaks":[]}
w:la la
%musicociel-lyrics {"paragraphBefore":true,"breaks":[]}
w:sol sol
`),
    ).toEqual([
      { segments: [{ lyrics: "la la" }] },
      { segments: [], empty: true },
      { segments: [{ lyrics: "sol sol" }] },
    ]);
  });

  it("reuses the same music events for multiple lyric verses", () => {
    expect(
      extractAbcLeadsheet(`X:1
K:C
"C"C "G"D |
w:la la
w:sol sol
`),
    ).toEqual([
      {
        segments: [
          { chord: "C", lyrics: "la " },
          { chord: "G", lyrics: "la" },
        ],
      },
      {
        segments: [
          { chord: "C", lyrics: "sol " },
          { chord: "G", lyrics: "sol" },
        ],
      },
    ]);
  });
});

describe("abcToChordPro", () => {
  it("wraps ABC without changing its source", () => {
    const converted = abcToChordPro(source);
    expect(converted).toContain("{title: Morning Melody}");
    expect(converted).toContain("{start_of_abc}\nX:1");
    expect(converted).toContain("W:Final lyrics line\n{end_of_abc}");
  });
});
