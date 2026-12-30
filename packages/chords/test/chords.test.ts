import { describe, expect, it } from "vitest";
import {
  formatChord,
  keyDistance,
  parseChord,
  validChordName,
  transposeChord,
} from "../src/index.js";

describe("chord symbols", () => {
  it("parses slash chords and preserves quality", () => {
    expect(parseChord("Am7/G")).toMatchObject({
      root: "A",
      quality: "m7",
      bass: "G",
    });
    expect(transposeChord("Am7/G", 2)).toBe("Bm7/A");
  });

  it("chooses accidentals from the target key", () => {
    expect(transposeChord("C", -2, { key: "Bb" })).toBe("Bb");
    expect(transposeChord("C", 1, { key: "G" })).toBe("C#");
    expect(transposeChord("Do", 6, { key: "Fa", notation: "latin" })).toBe(
      "Solb",
    );
    expect(transposeChord("A", 1, { key: "Dm" })).toBe("Bb");
    expect(transposeChord("A", 1, { key: "Ré m", notation: "latin" })).toBe(
      "Sib",
    );
    expect(transposeChord("A", 1, { key: "B", notation: "german" })).toBe("B");
  });

  it("keeps altered extensions unambiguous when transposed", () => {
    expect(transposeChord("C#b5", -1)).toBe("C(b5)");
    expect(parseChord("C(b5)")).toMatchObject({
      root: "C",
      quality: "(b5)",
    });
    expect(transposeChord("Db9", 0)).toBe("Db9");
    expect(transposeChord("C#9", 0)).toBe("C#9");
  });

  it("formats supported notation systems", () => {
    const chord = parseChord("Bb")!;
    expect(formatChord(chord, { notation: "latin", preference: "flat" })).toBe(
      "Sib",
    );
    expect(formatChord(chord, { notation: "german", preference: "flat" })).toBe(
      "B",
    );
    expect(keyDistance("C", "G")).toBe(7);
    expect(keyDistance("Am", "Bm")).toBe(2);
    expect(keyDistance("C", "Am")).toBe(9);
    expect(keyDistance("H", "C", { notation: "german" })).toBe(1);
    expect(keyDistance("Do", "Ré", { notation: "latin" })).toBe(2);
    expect(keyDistance("Ré m", "Mi", { notation: "latin" })).toBe(2);
    expect(() => keyDistance("C7", "D")).toThrow("Invalid key");
    expect(transposeChord("B", 2, { notation: "german" })).toBe("C");
    expect(transposeChord("H", 1, { notation: "german" })).toBe("C");
  });

  it("formats transposed chords in a notation different from the source", () => {
    expect(
      transposeChord("Bb7", 0, {
        notation: "english",
        outputNotation: "german",
      }),
    ).toBe("B7");
    expect(
      transposeChord("B", 0, {
        notation: "english",
        outputNotation: "german",
      }),
    ).toBe("H");
    expect(
      transposeChord("F#m", 0, {
        notation: "english",
        outputNotation: "german",
      }),
    ).toBe("Fism");
    expect(
      transposeChord("Eb", 0, {
        notation: "english",
        outputNotation: "german",
      }),
    ).toBe("Es");
    expect(
      transposeChord("C/E", 0, {
        notation: "english",
        outputNotation: "latin",
      }),
    ).toBe("Do/Mi");
    expect(
      transposeChord("Sib", 0, {
        notation: "latin",
        outputNotation: "english",
      }),
    ).toBe("Bb");
    expect(
      transposeChord("H7", 0, {
        notation: "german",
        outputNotation: "english",
      }),
    ).toBe("B7");
    expect(
      transposeChord("Fism", 2, {
        notation: "german",
        outputNotation: "latin",
      }),
    ).toBe("Sol#m");
    expect(transposeChord("Bb7", 0, { notation: "english" })).toBe("Bb7");
  });

  it("parses root names according to the requested notation", () => {
    expect(parseChord("Do7")).toMatchObject({
      root: "D",
      quality: "o7",
      rootPitch: 2,
    });
    expect(transposeChord("Do7", 2)).toBe("Eo7");
    expect(parseChord("Ré", { notation: "english" })).toBeNull();
    expect(parseChord("Do", { notation: "latin" })).toMatchObject({
      root: "Do",
      rootPitch: 0,
    });
    expect(parseChord("Ré", { notation: "latin" })).toMatchObject({
      root: "Ré",
      rootPitch: 2,
    });
  });

  it("falls back to the letter F when a Latin Fa quality is invalid", () => {
    for (const chord of ["Fadd9", "Faug"]) {
      expect(parseChord(chord, { notation: "latin" })).toMatchObject({
        root: "F",
      });
      expect(transposeChord(chord, 2, { notation: "latin" })).toBe(
        `Sol${chord.slice(1)}`,
      );
    }

    for (const chord of ["Fa", "Fa7", "Fam"])
      expect(parseChord(chord, { notation: "latin" })).toMatchObject({
        root: "Fa",
      });
  });

  it("accepts chord-quality tokens but rejects prose suffixes", () => {
    for (const chord of [
      "A",
      "Am7b5",
      "Cmaj7",
      "C(add9)",
      "C7(sus4)",
      "Cmaj7(no3)",
      "Csus4",
      "C7(#9)",
      "Cadd9",
      "C°7",
      "Cm/Eb",
    ])
      expect(parseChord(chord), chord).not.toBeNull();

    for (const text of ["Break", "Bridge", "Coda"])
      expect(parseChord(text), text).toBeNull();

    expect(parseChord("Cm7")?.quality).toBe("m7");
    expect(parseChord("CM7")?.quality).toBe("M7");
  });

  it("accepts capitalized Maj qualities", () => {
    expect(parseChord("CMaj7")?.quality).toBe("Maj7");
    expect(transposeChord("CMaj7", 2)).toBe("DMaj7");
  });

  it("does not treat uppercase B as an accidental", () => {
    expect(parseChord("DB7")).toBeNull();
    expect(transposeChord("DB7", 2)).toBe("DB7");
    expect(parseChord("B", { notation: "german" })).not.toBeNull();
    expect(parseChord("H", { notation: "german" })).not.toBeNull();
  });

  it("parses and transposes sixth-ninth chords with optional bass", () => {
    expect(parseChord("C6/9")).toMatchObject({ quality: "6/9" });
    expect(parseChord("Cm6/9")).toMatchObject({ quality: "m6/9" });
    expect(parseChord("C69")).toMatchObject({ quality: "69" });
    expect(parseChord("C6/9/E")).toMatchObject({
      quality: "6/9",
      bass: "E",
    });
    expect(transposeChord("C6/9", 2)).toBe("D6/9");
    expect(transposeChord("Cm6/9", 2)).toBe("Dm6/9");
    expect(transposeChord("C69", 2)).toBe("D69");
    expect(transposeChord("C6/9/E", 2)).toBe("D6/9/F#");
  });

  it("preserves spaces after commas in parenthesized alterations", () => {
    expect(parseChord("C7(b9, #11)")?.quality).toBe("7(b9, #11)");
    expect(transposeChord("C7(b9, #11)", 2)).toBe("D7(b9, #11)");
    expect(transposeChord("C(add9)", 2)).toBe("D(add9)");
  });

  it("parses, round-trips, and transposes parenthesized chord qualities", () => {
    for (const [source, expected] of [
      ["C(maj7)", "D(maj7)"],
      ["C7(+5)", "D7(+5)"],
      ["C(maj7,add9)", "D(maj7,add9)"],
      ["C7(b9, #11)", "D7(b9, #11)"],
      ["C(add9,sus4)", "D(add9,sus4)"],
    ]) {
      const chord = parseChord(source);
      expect(chord).not.toBeNull();
      expect(formatChord(chord!)).toBe(source);
      expect(transposeChord(source, 2)).toBe(expected);
    }
    expect(parseChord("C(foo)")).toBeNull();
    expect(parseChord("[Break]")).toBeNull();
  });

  it("formats English-parsed pitches in German without reinterpreting B", () => {
    expect(formatChord(parseChord("B")!, { notation: "german" })).toBe("H");
    expect(formatChord(parseChord("Bb")!, { notation: "german" })).toBe("B");
    expect(formatChord(parseChord("B/F#")!, { notation: "german" })).toBe(
      "H/Fis",
    );
  });

  it("transposes German B and H using internal pitches", () => {
    expect(transposeChord("H", 0, { notation: "german" })).toBe("H");
    expect(transposeChord("A", 2, { notation: "german" })).toBe("H");
    expect(transposeChord("C/A", 2, { notation: "german" })).toBe("D/H");
    expect(transposeChord("C", -1, { notation: "german" })).toBe("H");
    expect(transposeChord("B", 1, { notation: "german" })).toBe("H");
    expect(transposeChord("B", 0, { notation: "german" })).toBe("B");
    expect(transposeChord("As", 2, { notation: "german" })).toBe("B");
    expect(transposeChord("C/B", 0, { notation: "german" })).toBe("C/B");
    expect(transposeChord("C/H", 0, { notation: "german" })).toBe("C/H");
    expect(transposeChord("C/As", 2, { notation: "german" })).toBe("D/B");
  });

  it("formats German flats with German names", () => {
    const preference = {
      notation: "german" as const,
      preference: "flat" as const,
    };
    const des = parseChord("Des", { notation: "german" });
    const ges = parseChord("Ges", { notation: "german" });

    expect(transposeChord("D", 1, preference)).toBe("Es");
    expect(transposeChord("C/G", 1, preference)).toBe("Des/As");
    expect(transposeChord("F", 1, preference)).toBe("Ges");
    expect(transposeChord("Cb", 0, preference)).toBe("Ces");
    expect(transposeChord("Fb", 0, preference)).toBe("Fes");
    expect(transposeChord("B", 0, preference)).toBe("B");
    expect(transposeChord("H", 0, preference)).toBe("H");
    expect(des).toMatchObject({ root: "Des", rootPitch: 1 });
    expect(ges).toMatchObject({ root: "Ges", rootPitch: 6 });
    expect(formatChord(des!, preference)).toBe("Des");
    expect(formatChord(ges!, preference)).toBe("Ges");
  });

  it("parses German sus qualities without consuming s as a flat suffix", () => {
    expect(parseChord("Gsus4", { notation: "german" })).toMatchObject({
      root: "G",
      quality: "sus4",
      rootPitch: 7,
    });
    expect(parseChord("Asus2", { notation: "german" })).toMatchObject({
      root: "A",
      quality: "sus2",
      rootPitch: 9,
    });
    expect(parseChord("Esus", { notation: "german" })).toMatchObject({
      root: "E",
      quality: "sus",
      rootPitch: 4,
    });
    expect(transposeChord("Gsus4", 2, { notation: "german" })).toBe("Asus4");
    expect(transposeChord("Asus2", 2, { notation: "german" })).toBe("Hsus2");
    expect(transposeChord("Esus", 2, { notation: "german" })).toBe("Fissus");
    expect(parseChord("Es", { notation: "german" })?.rootPitch).toBe(3);
    expect(parseChord("As", { notation: "german" })?.rootPitch).toBe(8);
    expect(parseChord("Ges", { notation: "german" })?.rootPitch).toBe(6);
  });

  it("parses German sharp suffixes on roots and basses", () => {
    expect(parseChord("Fis", { notation: "german" })).toMatchObject({
      root: "Fis",
      rootPitch: 6,
    });
    expect(parseChord("Cis7", { notation: "german" })).toMatchObject({
      root: "Cis",
      quality: "7",
      rootPitch: 1,
    });
    expect(parseChord("H7/Fis", { notation: "german" })).toMatchObject({
      root: "H",
      quality: "7",
      bass: "Fis",
      rootPitch: 11,
      bassPitch: 6,
    });
    expect(parseChord("fis", { notation: "german" })).toMatchObject({
      root: "fis",
      rootPitch: 6,
    });
    expect(transposeChord("Fis", 1, { notation: "german" })).toBe("G");
    expect(
      transposeChord("H7/Fis", 2, {
        notation: "german",
        preference: "sharp",
      }),
    ).toBe("Cis7/Gis");
    expect(transposeChord("fis", 1, { notation: "german" })).toBe("G");
  });

  it("parses and preserves Unicode accidentals in roots and basses", () => {
    expect(parseChord("C♯")).toMatchObject({ root: "C♯", rootPitch: 1 });
    expect(parseChord("E♭/B♭")).toMatchObject({
      root: "E♭",
      rootPitch: 3,
      bass: "B♭",
      bassPitch: 10,
    });
    expect(formatChord(parseChord("C♯")!)).toBe("C♯");
    expect(formatChord(parseChord("E♭/B♭")!)).toBe("E♭/B♭");
    expect(transposeChord("C♯", 1)).toBe("D");
    expect(transposeChord("C♯", 2)).toBe("D♯");
    expect(transposeChord("E♭/B♭", 2)).toBe("F/C");
    expect(transposeChord("E♭/B♭", 3)).toBe("G♭/D♭");
  });

  it("validates chord names across supported notations", () => {
    expect(validChordName("C/E")).toBe("C/E");
    expect(validChordName("Lam7")).toBe("Lam7");
    expect(validChordName("H7")).toBe("H7");
    expect(validChordName("not a chord")).toBeUndefined();
  });

  it("leaves non-chord input unchanged", () => {
    expect(transposeChord("not a chord", 5)).toBe("not a chord");
  });
});
