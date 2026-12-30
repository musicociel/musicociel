import { describe, expect, it } from "vitest";
import {
  abcScoreSystemIndexAt,
  abcTransposition,
  extractAbcLyrics,
  formatAbcChordName,
  prepareAbcForRender,
  rewriteAbcTuneChords,
} from "../src/client/lib/abc.js";

describe("ABC helpers", () => {
  it("maps source positions to containing or following score systems", () => {
    const systems = [
      { start: 10, end: 30 },
      { start: 30, end: 55 },
      { start: 70, end: 100 },
    ];
    expect(abcScoreSystemIndexAt(systems, 10)).toBe(0);
    expect(abcScoreSystemIndexAt(systems, 29)).toBe(0);
    expect(abcScoreSystemIndexAt(systems, 30)).toBe(1);
    expect(abcScoreSystemIndexAt(systems, 60)).toBe(2);
    expect(abcScoreSystemIndexAt(systems, 120)).toBe(-1);
    expect(abcScoreSystemIndexAt([], 10)).toBe(-1);
  });

  it("extracts aligned w: lyrics with ABC syllable and melisma cleanup", () => {
    const abc = [
      "X:1",
      "K:G",
      "G2 B2 d2 | c2 A2 F2 |",
      "w: A-ma-zing grace_ how * sweet | the~sound % comment",
      "G2 B2 d2 | G6 |",
      "w: that saved a wretch like me\\-oh",
    ].join("\n");

    expect(extractAbcLyrics(abc)).toEqual([
      "Amazing grace how sweet the sound",
      "that saved a wretch like me-oh",
    ]);
  });

  it("groups multi-verse w: lines by verse and appends W: lines", () => {
    const abc = [
      "X:1",
      "K:C",
      "C2 D2 E2 F2 |",
      "w: Verse one line one",
      "w: Verse two line one",
      "G2 A2 B2 c2 |",
      "w: Verse one line two",
      "w: Verse two line two",
      "W: Final refrain",
    ].join("\n");

    expect(extractAbcLyrics(abc)).toEqual([
      "Verse one line one",
      "Verse one line two",
      "Verse two line one",
      "Verse two line two",
      "Final refrain",
    ]);
  });

  it("keeps lyric layout comments compatible with abcjs parsing", async () => {
    const abcjs = await import("abcjs");
    const tunes = abcjs.parseOnly(
      [
        "X:1",
        "T:Layout metadata",
        "K:C",
        "C4 D4 |",
        '%musicociel-lyrics {"paragraphBefore":false,"breaks":[{"at":1}]}',
        "w:one two",
      ].join("\n"),
    );

    expect(tunes).toHaveLength(1);
    const serialized = JSON.stringify(tunes[0]);
    expect(serialized).toContain('"syllable":"one"');
    expect(serialized).toContain('"syllable":"two"');
    expect(serialized).not.toContain("musicociel-lyrics");
  });

  it("returns no lyrics for purely instrumental ABC", () => {
    const abc = ["X:1", "K:G", "|: G2 B2 d2 | c2 A2 F2 :|"].join("\n");
    expect(extractAbcLyrics(abc)).toEqual([]);
  });

  it("computes ABC transposition including capo and shortest octave shift", () => {
    expect(abcTransposition("G", undefined, 0, 0)).toBe(0);
    expect(abcTransposition("G", undefined, 2, 0)).toBe(2);
    expect(abcTransposition("G", undefined, 0, 2)).toBe(-2);
    expect(abcTransposition("G", undefined, 2, 2)).toBe(0);
    expect(abcTransposition("C", "B", 0, 0)).toBe(-1);
  });

  it("normalizes Latin/German input chords for abcjs while preserving positional annotations", () => {
    const abc = [
      "X:1",
      'T:"Sol" Title',
      "K:G",
      '"Sol"G2 "^Allegro"B2 "Do"c2 | "Mim/Si"e2 "_p"d2 |',
    ].join("\n");

    const prepared = prepareAbcForRender(abc, undefined);
    expect(prepared.chordOutputNotation).toBe("latin");
    expect(prepared.abc).toContain('T:"Sol" Title');
    expect(prepared.abc).toContain(
      '"G"G2 "^Allegro"B2 "C"c2 | "Em/B"e2 "_p"d2 |',
    );
  });

  it("formats abcjs chords into English, German, and Latin notations", () => {
    expect(formatAbcChordName("G", "latin")).toBe("Sol");
    expect(formatAbcChordName("B♭", "german")).toBe("B");
    expect(formatAbcChordName("B", "german")).toBe("H");
    expect(formatAbcChordName("F♯m7/C♯", "latin")).toBe("Fa♯m7/Do♯");
    expect(formatAbcChordName("NotAChord", "latin")).toBe("NotAChord");
  });

  it("rewrites default chords on parsed abcjs tunes and leaves positional annotations untouched", () => {
    const tune = {
      lines: [
        {
          staff: [
            {
              voices: [
                [
                  {
                    chord: [
                      { name: "G", position: "default" },
                      { name: "Allegro", position: "above" },
                      { name: "B♭/D", position: "default" },
                    ],
                  },
                ],
              ],
            },
          ],
        },
      ],
    };

    rewriteAbcTuneChords(tune, "latin");
    expect(tune.lines[0]!.staff[0]!.voices[0]![0]!.chord).toEqual([
      { name: "Sol", position: "default" },
      { name: "Allegro", position: "above" },
      { name: "Si♭/Ré", position: "default" },
    ]);
  });
});
