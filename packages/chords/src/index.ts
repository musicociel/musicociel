export type Notation = "english" | "latin" | "german";
export type AccidentalPreference = "sharp" | "flat";

export interface Chord {
  root: string;
  quality: string;
  bass?: string;
  original?: string;
  rootPitch?: number;
  bassPitch?: number;
  notation?: Notation;
}

const semitones: Record<string, number> = {
  C: 0,
  "B#": 0,
  Dbb: 0,
  "C#": 1,
  Db: 1,
  "B##": 1,
  D: 2,
  "C##": 2,
  Ebb: 2,
  "D#": 3,
  Eb: 3,
  Fbb: 3,
  E: 4,
  Fb: 4,
  "D##": 4,
  F: 5,
  "E#": 5,
  Gbb: 5,
  "F#": 6,
  Gb: 6,
  "E##": 6,
  G: 7,
  "F##": 7,
  Abb: 7,
  "G#": 8,
  Ab: 8,
  "G##": 9,
  A: 9,
  Bbb: 9,
  "A#": 10,
  Bb: 10,
  Cbb: 10,
  B: 11,
  Cb: 11,
  "A##": 11,
};
const sharpNotes = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];
const flatNotes = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
];
const germanFlatNotes: Record<string, string> = {
  Bb: "B",
  Eb: "Es",
  Ab: "As",
  Db: "Des",
  Gb: "Ges",
  Cb: "Ces",
  Fb: "Fes",
};

function pitch(note: string): number | undefined {
  const normalized = note[0]?.toUpperCase() + note.slice(1);
  return semitones[normalized];
}

function noteNamePattern(notation: Notation = "english"): string {
  if (notation === "latin") return "(?:Do|Ré|Re|Mi|Fa|Sol|La|Si|Ti|[A-G])";
  if (notation === "german") return "[A-GH]";
  return "[A-G]";
}

function isGermanFlatSpelling(note: string | undefined): boolean {
  return note !== undefined && /(?:es|s)$/iu.test(note) && !/is$/iu.test(note);
}

const parenthesizedQualityItem = String.raw`(?:(?:maj|Maj|min|mi|dim|aug|sus|add|alt|no|m|M|o|°|ø|Δ|\+|-)?\d+|[b#♭♯]?(?:(?:add|sus|no)?\d+))`;
const chordQualityPattern = new RegExp(
  String.raw`^(?:(?:maj|Maj|min|mi|dim|aug|sus|add|alt|no|m|M|o|°|ø|Δ|\+|-|6\/9)|\d+|[b#♭♯]\d+|\(${parenthesizedQualityItem}(?: *, *${parenthesizedQualityItem})*\))*$`,
);

function parseNote(
  note: string,
  notation: Notation = "english",
): { pitch: number; spelling: string } | undefined {
  const accidentalPattern =
    notation === "german"
      ? "(bb|##|b|#|♭|♯|is|es|s(?!us))?"
      : "(bb|##|b|#|♭|♯)?";
  const match = new RegExp(
    `^(${noteNamePattern(notation)})${accidentalPattern}$`,
    "i",
  ).exec(note);
  if (!match || match[2]?.includes("B")) return undefined;
  const names: Record<string, string> = {
    do: "C",
    re: "D",
    ré: "D",
    mi: "E",
    fa: "F",
    sol: "G",
    la: "A",
    si: "B",
    ti: "B",
    h: "B",
  };
  const base = names[match[1]!.toLowerCase()] ?? match[1]!.toUpperCase();
  const accidental = match[2]
    ?.toLowerCase()
    ?.replace("♭", "b")
    .replace("♯", "#")
    .replace("is", "#")
    .replace("es", "b")
    .replace("s", "b");
  const alter =
    accidental === "bb"
      ? -2
      : accidental === "b"
        ? -1
        : accidental === "##"
          ? 2
          : accidental === "#"
            ? 1
            : 0;
  const value =
    notation === "german" && match[1]!.toUpperCase() === "B" && alter === 0
      ? 10
      : pitch(base);
  return value === undefined
    ? undefined
    : { pitch: (value + alter + 12) % 12, spelling: match[0] };
}

export function parseChord(
  value: string,
  options: { notation?: Notation } = {},
): Chord | null {
  const noteName = noteNamePattern(options.notation);
  const accidental =
    options.notation === "german"
      ? "((?:bb|##|b|#|♭|♯|is|es|s(?!us))?)"
      : "((?:bb|##|b|#|♭|♯)?)";
  const match = new RegExp(
    `^(${noteName})${accidental}(.*?)(?:/(${noteName})${accidental})?$`,
    "i",
  ).exec(value.trim());
  if (!match) return null;
  const quality = match[3] ?? "";
  if (!chordQualityPattern.test(quality)) {
    if (options.notation !== "latin") return null;
    const fallback = parseChord(value, { notation: "english" });
    return fallback ? { ...fallback, notation: "latin" } : null;
  }
  const root = `${match[1]}${match[2]}`;
  const parsedRoot = parseNote(root, options.notation);
  if (!parsedRoot) return null;
  const bass = match[4] ? `${match[4]}${match[5] ?? ""}` : undefined;
  const parsedBass = bass ? parseNote(bass, options.notation) : undefined;
  if (bass && !parsedBass) return null;
  return {
    root,
    quality,
    ...(bass ? { bass } : {}),
    rootPitch: parsedRoot.pitch,
    ...(parsedBass ? { bassPitch: parsedBass.pitch } : {}),
    notation: options.notation ?? "english",
    original: value,
  };
}

function spellingFor(
  pitchClass: number,
  preference: AccidentalPreference,
  notation: Notation,
  sourceSpelling?: string,
): string {
  const note = (preference === "flat" ? flatNotes : sharpNotes)[pitchClass]!;
  if (notation === "latin") {
    const natural = ["C", "D", "E", "F", "G", "A", "B"].indexOf(note[0]!);
    const syllables = ["Do", "Ré", "Mi", "Fa", "Sol", "La", "Si"];
    return `${syllables[natural]!}${note.includes("#") ? "#" : note.includes("b") ? "b" : ""}`;
  }
  if (notation === "german") {
    const sourceFlat =
      sourceSpelling &&
      `${sourceSpelling[0]!.toUpperCase()}${sourceSpelling.slice(1)}`;
    if (
      preference === "flat" &&
      sourceFlat &&
      /^[A-G]b$/u.test(sourceFlat) &&
      pitch(sourceFlat) === pitchClass
    )
      return germanFlatNotes[sourceFlat]!;
    if (note === "B") return "H";
    if (note.endsWith("#")) return `${note.slice(0, -1)}is`;
    return germanFlatNotes[note] ?? note;
  }
  return note;
}

function preserveAccidentalStyle(note: string, unicode: boolean): string {
  return unicode ? note.replace(/#/g, "♯").replace(/b/g, "♭") : note;
}

function formatQuality(quality: string): string {
  const alteredExtension = /^([b#♭♯]\d+)(?!\d)(.*)$/u.exec(quality);
  return alteredExtension
    ? `(${alteredExtension[1]})${alteredExtension[2]}`
    : quality;
}

export function formatChord(
  chord: Chord,
  options: { notation?: Notation; preference?: AccidentalPreference } = {},
): string {
  const notation = options.notation ?? "english";
  const preference =
    options.preference ??
    (/[b♭]/u.test(chord.root)
      ? "flat"
      : /[#♯]/u.test(chord.root)
        ? "sharp"
        : chord.notation === "german" && chord.root.toUpperCase() === "B"
          ? "flat"
          : "sharp");
  const root =
    chord.rootPitch === undefined
      ? parseNote(chord.root, notation)
      : { pitch: chord.rootPitch, spelling: chord.root };
  const bass = chord.bass
    ? chord.bassPitch === undefined
      ? parseNote(chord.bass, notation)
      : { pitch: chord.bassPitch, spelling: chord.bass }
    : undefined;
  if (!root) return chord.original ?? `${chord.root}${chord.quality}`;
  const unicode = /[♭♯]/u.test(`${chord.root}${chord.bass ?? ""}`);
  const rootText = preserveAccidentalStyle(
    spellingFor(root.pitch, preference, notation, root.spelling),
    unicode,
  );
  const bassText = bass
    ? `/${preserveAccidentalStyle(
        spellingFor(bass.pitch, preference, notation, bass.spelling),
        unicode,
      )}`
    : "";
  return `${rootText}${formatQuality(chord.quality)}${bassText}`;
}

function keyPreference(
  key: string | undefined,
  notation?: Notation,
): AccidentalPreference | undefined {
  if (!key) return undefined;
  const compactKey = key.replace(/\s+/gu, "");
  const minor = /m$/i.test(compactKey);
  const tonic = minor ? compactKey.slice(0, -1) : compactKey;
  if (/[b♭]/u.test(tonic)) return "flat";
  if (/[#♯]/u.test(tonic)) return "sharp";
  if (notation === "german" && /is$/iu.test(tonic)) return "sharp";
  if (notation === "german" && /(?:es|s)$/iu.test(tonic)) return "flat";
  const parsed = parseNote(tonic, notation);
  if (!parsed) return "sharp";
  const flatMajorKeyPitches = new Set([5, 10, 3, 8, 1, 6]);
  const flatMinorKeyPitches = new Set([2, 7, 0, 5]);
  return (minor ? flatMinorKeyPitches : flatMajorKeyPitches).has(parsed.pitch)
    ? "flat"
    : "sharp";
}

export function transposeChord(
  chord: string,
  semitonesBy: number,
  options: {
    key?: string;
    preference?: AccidentalPreference;
    notation?: Notation;
    outputNotation?: Notation;
  } = {},
): string {
  const parsed = parseChord(
    chord,
    options.notation ? { notation: options.notation } : {},
  );
  if (!parsed) return chord;
  const root = parseNote(parsed.root, options.notation)!;
  const bass = parsed.bass
    ? parseNote(parsed.bass, options.notation)
    : undefined;
  const inputNotes = `${parsed.root}${parsed.bass ?? ""}`;
  const germanFlatSpelling =
    options.notation === "german" &&
    (isGermanFlatSpelling(parsed.root) ||
      isGermanFlatSpelling(parsed.bass) ||
      parsed.root.toUpperCase() === "B" ||
      parsed.bass?.toUpperCase() === "B");
  const preference =
    options.preference ??
    keyPreference(options.key, options.notation) ??
    (/[b♭]/u.test(inputNotes) || germanFlatSpelling ? "flat" : "sharp");
  const notation = options.notation ?? "english";
  const outputNotation = options.outputNotation ?? notation;
  const unicode = /[♭♯]/u.test(inputNotes);
  const rootText = preserveAccidentalStyle(
    spellingFor(
      (root.pitch + (semitonesBy % 12) + 12) % 12,
      preference,
      outputNotation,
      outputNotation === notation ? parsed.root : undefined,
    ),
    unicode,
  );
  const bassText = bass
    ? `/${preserveAccidentalStyle(
        spellingFor(
          (bass.pitch + (semitonesBy % 12) + 12) % 12,
          preference,
          outputNotation,
          outputNotation === notation ? parsed.bass : undefined,
        ),
        unicode,
      )}`
    : "";
  return `${rootText}${formatQuality(parsed.quality)}${bassText}`;
}

export function keyDistance(
  from: string,
  to: string,
  options: { notation?: Notation } = {},
): number {
  const parseKey = (key: string) => {
    const compactKey = key.replace(/\s+/gu, "");
    const tonic = /m$/iu.test(compactKey)
      ? compactKey.slice(0, -1)
      : compactKey;
    return parseNote(tonic, options.notation);
  };
  const a = parseKey(from);
  const b = parseKey(to);
  if (!a || !b) throw new Error("Invalid key");
  return (b.pitch - a.pitch + 12) % 12;
}

/**
 * Returns a parseable chord name, accepting the English, Latin, and German
 * spellings supported by Musicociel.
 */
export function validChordName(value: string): string | undefined {
  const chord = value.trim();
  return chord &&
    (parseChord(chord) ??
      parseChord(chord, { notation: "latin" }) ??
      parseChord(chord, { notation: "german" }))
    ? chord
    : undefined;
}
