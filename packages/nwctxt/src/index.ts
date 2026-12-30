import { parse as parseNwctxt } from "nwctxt/parser";
import {
  clefToBaseNote,
  computeDuration,
  noteInfo,
  resolveTimeSignature,
} from "nwctxt/utils";
import { validChordName } from "@musicociel/chords";

type NWCTXTAccidental = "" | "#" | "b" | "n" | "v" | "x";

interface NWCTXTPosition {
  accidental: NWCTXTAccidental;
  position: number;
  tie: boolean;
}

interface NWCTXTDuration {
  Base: "Whole" | "Half" | "4th" | "8th" | "16th" | "32nd" | "64th";
  Dotted?: boolean;
  DblDotted?: boolean;
  Slur?: boolean;
  Accent?: boolean;
  Triplet?: boolean | "First" | "End";
  Staccato?: boolean;
  Grace?: boolean;
  Tenuto?: boolean;
}

type NWCTXTBarFields = {
  Style?:
    | "Single"
    | "Double"
    | "BrokenSingle"
    | "BrokenDouble"
    | "SectionOpen"
    | "SectionClose"
    | "LocalRepeatOpen"
    | "LocalRepeatClose"
    | "MasterRepeatOpen"
    | "MasterRepeatClose"
    | "Transparent";
  Repeat?: number;
};

type NWCTXTClefFields = {
  Type: "Treble" | "Bass" | "Alto" | "Tenor" | "Percussion";
  OctaveShift?: "Octave Down" | "Octave Up";
};

type NWCTXTKeyFields = {
  Signature: string[];
  Tonic: string;
};

type NWCTXTTimeSigFields = {
  Signature: "Common" | "AllaBreve" | [number, number];
};

type NWCTXTMusicItem =
  | {
      name: "Note";
      fields: { Dur: NWCTXTDuration; Pos: NWCTXTPosition };
    }
  | {
      name: "Chord";
      fields: {
        Dur: NWCTXTDuration;
        Pos: NWCTXTPosition[];
        Dur2?: NWCTXTDuration;
        Pos2?: NWCTXTPosition[];
      };
    }
  | { name: "Rest"; fields: { Dur: NWCTXTDuration } }
  | {
      name: "RestChord";
      fields: {
        Dur: NWCTXTDuration;
        Dur2: NWCTXTDuration;
        Pos2: NWCTXTPosition[];
      };
    }
  | { name: "Bar"; fields: NWCTXTBarFields }
  | { name: "Clef"; fields: NWCTXTClefFields }
  | { name: "Key"; fields: NWCTXTKeyFields }
  | { name: "TimeSig"; fields: NWCTXTTimeSigFields }
  | {
      name: "Tempo";
      fields: { Tempo: number; Base?: string; Text?: string };
    }
  | {
      name: "Ending";
      fields: { Endings?: (number | "D")[] };
    }
  | { name: "Dynamic"; fields: { Style: string } }
  | { name: "TempoVariance"; fields: { Style?: string } }
  | { name: "PerformanceStyle"; fields: { Style?: string } }
  | { name: "Text"; fields: { Text?: string } }
  | { name: "Flow"; fields: { Style: string } }
  | { name: "MPC"; fields: Record<string, unknown> }
  | { name: "SustainPedal"; fields: Record<string, unknown> }
  | { name: "User"; fields: Record<string, unknown> }
  | { name: "Instrument"; fields: Record<string, unknown> };

interface NWCTXTStaff {
  properties: {
    AddStaff?: { Name?: string; Label?: string };
  };
  music: NWCTXTMusicItem[];
  lyrics: { Text: string }[];
}

interface NWCTXTFile {
  properties: {
    SongInfo?: { Title?: string; Author?: string };
  };
  staffs: NWCTXTStaff[];
}

export interface NwctxtConversionResult {
  abc: string;
  warnings: string[];
}

interface ConversionWarnings {
  unsupported: Map<string, number>;
  messages: Set<string>;
}

function omitUnsupported(warnings: ConversionWarnings, name: string): void {
  warnings.unsupported.set(name, (warnings.unsupported.get(name) ?? 0) + 1);
}

function warningLines(warnings: ConversionWarnings): string[] {
  const lines = [...warnings.messages];
  const unsupported = [...warnings.unsupported]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, count]) => `${name}${count > 1 ? ` (${count})` : ""}`);
  if (unsupported.length) {
    lines.push(`Unsupported NWCTXT objects omitted: ${unsupported.join(", ")}`);
  }
  return lines;
}

function gcd(left: number, right: number): number {
  return right === 0 ? left : gcd(right, left % right);
}

function durationTicks(duration: NWCTXTDuration): number {
  return Math.round(computeDuration(duration));
}

function abcDuration(ticks: number): string {
  // Durations are expressed in units of L:1/16. One sixteenth is 120 ticks
  // in nwctxt's 480-ticks-per-quarter model.
  let numerator = Math.max(0, Math.round(ticks));
  let denominator = 120;
  const divisor = gcd(numerator, denominator);
  numerator /= divisor;
  denominator /= divisor;
  if (denominator === 1) return numerator === 1 ? "" : `${numerator}`;
  if (numerator === 1) return `/${denominator}`;
  return `${numerator}/${denominator}`;
}

const abcAccidentals: Record<NWCTXTAccidental, string> = {
  "": "",
  "#": "^",
  b: "_",
  n: "=",
  v: "__",
  x: "^^",
};

function abcPitch(position: NWCTXTPosition, clefBaseNote: number): string {
  const info = noteInfo(position, clefBaseNote);
  let letter: string;
  // nwctxt's octave number is floor(midiNote / 12), so C4-B4 use 5.
  // ABC writes that octave with uppercase letters; the next one with lowercase.
  if (info.octave >= 6) {
    letter = `${info.noteName.toLowerCase()}${"'".repeat(info.octave - 6)}`;
  } else {
    letter = `${info.noteName}${",".repeat(Math.max(0, 5 - info.octave))}`;
  }
  return `${abcAccidentals[position.accidental]}${letter}`;
}

function abcPitchedEvent(
  positions: readonly NWCTXTPosition[],
  duration: NWCTXTDuration,
  clefBaseNote: number,
): string {
  const length = abcDuration(durationTicks(duration));
  if (positions.length === 0) return `z${length}`;
  const tied = positions.some((position) => position.tie) ? "-" : "";
  if (positions.length === 1) {
    return `${abcPitch(positions[0]!, clefBaseNote)}${length}${tied}`;
  }
  const pitches = positions
    .map((position) => abcPitch(position, clefBaseNote))
    .join("");
  return `[${pitches}]${length}${tied}`;
}

function abcClef(clef: NWCTXTClefFields): string {
  const base = clef.Type === "Percussion" ? "perc" : clef.Type.toLowerCase();
  const octave =
    clef.OctaveShift === "Octave Down"
      ? "-8"
      : clef.OctaveShift === "Octave Up"
        ? "+8"
        : "";
  return `${base}${octave}`;
}

const sharpOrder = ["F#", "C#", "G#", "D#", "A#", "E#", "B#"];
const flatOrder = ["Bb", "Eb", "Ab", "Db", "Gb", "Cb", "Fb"];
const sharpMajor = ["G", "D", "A", "E", "B", "F#", "C#"];
const sharpMinor = ["Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m"];
const flatMajor = ["F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb"];
const flatMinor = ["Dm", "Gm", "Cm", "Fm", "Bbm", "Ebm", "Abm"];

function abcKey(key: NWCTXTKeyFields, warnings: ConversionWarnings): string {
  const signature = key.Signature.filter(Boolean);
  if (!signature.length) return key.Tonic === "A" ? "Am" : "C";
  const sharps = signature.filter((item) => item.endsWith("#")).length;
  const flats = signature.filter((item) => item.endsWith("b")).length;
  const sharp = sharps > 0;
  const order = sharp ? sharpOrder : flatOrder;
  const count = sharp ? sharps : flats;
  const canonical =
    count === signature.length &&
    count >= 1 &&
    count <= order.length &&
    signature.every((item, index) => item === order[index]);
  if (!canonical) {
    warnings.messages.add(
      "Nonstandard key signatures are approximated in ABC conversion",
    );
  }
  const clamped = Math.max(1, Math.min(count, order.length));
  const major = (sharp ? sharpMajor : flatMajor)[clamped - 1]!;
  const minor = (sharp ? sharpMinor : flatMinor)[clamped - 1]!;
  return minor.startsWith(key.Tonic) ? minor : major;
}

function abcTimeSignature(signature: NWCTXTTimeSigFields["Signature"]): string {
  const [numerator, denominator] = resolveTimeSignature(signature);
  return `${numerator}/${denominator}`;
}

function abcTempoBase(base: string | undefined): string {
  switch (base) {
    case "Eighth":
      return "1/8";
    case "Eighth Dotted":
      return "3/8";
    case "Half":
      return "1/2";
    case "Half Dotted":
      return "3/4";
    case "Quarter Dotted":
      return "3/8";
    default:
      return "1/4";
  }
}

function headerText(value: string): string {
  return value.replace(/\s+/gu, " ").replaceAll("%", "\\%").trim();
}

function voiceText(value: string): string {
  return headerText(value).replaceAll('"', "'").replaceAll("\\", " ");
}

function annotationText(text: string): string | undefined {
  const normalized = headerText(text).replaceAll('"', "'");
  if (!normalized) return undefined;
  return `"${validChordName(normalized) ?? `^${normalized}`}"`;
}

function abcBar(bar: NWCTXTBarFields): string {
  switch (bar.Style) {
    case "Double":
      return "||";
    case "SectionOpen":
      return "[|";
    case "SectionClose":
      return "|]";
    case "LocalRepeatOpen":
    case "MasterRepeatOpen":
      return "|:";
    case "LocalRepeatClose":
    case "MasterRepeatClose":
      return ":|";
    case "Transparent":
      return "[|]";
    default:
      return "|";
  }
}

interface MeasureItem {
  start: number;
  duration: number;
  content: string;
  overlayContent?: string;
  overlayDuration?: number;
}

interface StaffState {
  parts: string[];
  measureItems: MeasureItem[];
  measureCursor: number;
}

function finishMeasure(state: StaffState, bar: string): void {
  const main = state.measureItems.map((item) => item.content).join(" ");
  const overlayItems = state.measureItems.filter(
    (item) => item.overlayContent && item.overlayDuration !== undefined,
  );
  let measure = main;
  if (overlayItems.length) {
    const overlayParts: string[] = [];
    let overlayCursor = 0;
    for (const item of overlayItems) {
      if (item.start > overlayCursor) {
        overlayParts.push(`x${abcDuration(item.start - overlayCursor)}`);
      }
      overlayParts.push(item.overlayContent!);
      overlayCursor = item.start + item.overlayDuration!;
    }
    measure = `${measure} & ${overlayParts.join(" ")}`;
  }
  if (measure.trim()) state.parts.push(measure);
  state.parts.push(bar);
  state.measureItems = [];
  state.measureCursor = 0;
}

function pushMeasureItem(
  state: StaffState,
  durationTicksValue: number,
  content: string,
  overlay?: { durationTicks: number; content: string },
): void {
  const item: MeasureItem = {
    start: state.measureCursor,
    duration: durationTicksValue,
    content,
  };
  if (overlay) {
    item.overlayContent = overlay.content;
    item.overlayDuration = overlay.durationTicks;
  }
  state.measureItems.push(item);
  state.measureCursor += durationTicksValue;
}

function pushOverlayItem(state: StaffState, content: string): void {
  state.measureItems.push({
    start: state.measureCursor,
    duration: 0,
    content,
  });
}

type MusicFields<Name extends NWCTXTMusicItem["name"]> =
  Extract<NWCTXTMusicItem, { name: Name }> extends { fields: infer Fields }
    ? Fields
    : never;

function firstMusicValue<Name extends NWCTXTMusicItem["name"]>(
  staff: NWCTXTStaff,
  name: Name,
): MusicFields<Name> | undefined {
  for (const item of staff.music) {
    if (
      item.name === "Note" ||
      item.name === "Chord" ||
      item.name === "Rest" ||
      item.name === "RestChord"
    )
      return undefined;
    if (item.name === name) {
      return item.fields as unknown as MusicFields<Name>;
    }
  }
  return undefined;
}

function staffLyrics(staff: NWCTXTStaff): string[] {
  return staff.lyrics.flatMap((lyric) =>
    lyric.Text.replace(/\r\n|\r/g, "\n")
      .split(/\n[ \t]*\n/u)
      .map((verse) =>
        verse
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .join(" ")
          .replaceAll("_", "~")
          .replaceAll("%", "\\%")
          .replace(/\s+/gu, " ")
          .trim(),
      )
      .filter(Boolean),
  );
}

const flowLabels: Record<string, string> = {
  Coda: "Coda",
  Segno: "Segno",
  Fine: "Fine",
  ToCoda: "To Coda",
  DaCapo: "Da Capo",
  DCalCoda: "D.C. al Coda",
  DCalFine: "D.C. al Fine",
  DalSegno: "Dal Segno",
  DSalCoda: "D.S. al Coda",
  DSalFine: "D.S. al Fine",
};

function convertStaff(
  staff: NWCTXTStaff,
  index: number,
  defaults: { key: string; timeSignature: string; tempo?: string },
  warnings: ConversionWarnings,
): { id: string; declaration: string; body: string[] } {
  const id = `${index + 1}`;
  const initialClef =
    firstMusicValue(staff, "Clef") ??
    ({ Type: "Treble" } satisfies NWCTXTClefFields);

  let clefBaseNote = clefToBaseNote(initialClef);
  const state: StaffState = { parts: [], measureItems: [], measureCursor: 0 };
  let seenMusic = false;

  for (const item of staff.music) {
    switch (item.name) {
      case "Clef": {
        const clef = item.fields;
        clefBaseNote = clefToBaseNote(clef);
        if (seenMusic) pushOverlayItem(state, `[K:clef=${abcClef(clef)}]`);
        break;
      }
      case "Key": {
        const key = abcKey(item.fields, warnings);
        if (seenMusic || key !== defaults.key)
          pushOverlayItem(state, `[K:${key}]`);
        break;
      }
      case "TimeSig": {
        const timeSignature = abcTimeSignature(item.fields.Signature);
        if (seenMusic || timeSignature !== defaults.timeSignature)
          pushOverlayItem(state, `[M:${timeSignature}]`);
        break;
      }
      case "Tempo": {
        const tempo = `[Q:${abcTempoBase(item.fields.Base)}=${item.fields.Tempo}]`;
        const defaultTempo = `[Q:${defaults.tempo ?? ""}]`;
        if (seenMusic || tempo !== defaultTempo) pushOverlayItem(state, tempo);
        break;
      }
      case "Note": {
        seenMusic = true;
        pushMeasureItem(
          state,
          durationTicks(item.fields.Dur),
          abcPitchedEvent([item.fields.Pos], item.fields.Dur, clefBaseNote),
        );
        break;
      }
      case "Chord": {
        seenMusic = true;
        const overlay =
          item.fields.Pos2 && item.fields.Dur2
            ? {
                durationTicks: durationTicks(item.fields.Dur2),
                content: abcPitchedEvent(
                  item.fields.Pos2,
                  item.fields.Dur2,
                  clefBaseNote,
                ),
              }
            : undefined;
        pushMeasureItem(
          state,
          durationTicks(item.fields.Dur),
          abcPitchedEvent(item.fields.Pos, item.fields.Dur, clefBaseNote),
          overlay,
        );
        break;
      }
      case "Rest": {
        seenMusic = true;
        pushMeasureItem(
          state,
          durationTicks(item.fields.Dur),
          `z${abcDuration(durationTicks(item.fields.Dur))}`,
        );
        break;
      }
      case "RestChord": {
        seenMusic = true;
        pushMeasureItem(
          state,
          durationTicks(item.fields.Dur),
          `z${abcDuration(durationTicks(item.fields.Dur))}`,
          {
            durationTicks: durationTicks(item.fields.Dur2),
            content: abcPitchedEvent(
              item.fields.Pos2,
              item.fields.Dur2,
              clefBaseNote,
            ),
          },
        );
        break;
      }
      case "Bar":
        finishMeasure(state, abcBar(item.fields));
        break;
      case "Ending": {
        if (state.measureItems.length) finishMeasure(state, "|");
        const endings = (item.fields.Endings ?? []).filter(
          (ending): ending is number => typeof ending === "number",
        );
        pushOverlayItem(state, `[${endings.join(",") || "1"}`);
        break;
      }
      case "Dynamic":
        pushOverlayItem(state, `!${item.fields.Style}!`);
        break;
      case "TempoVariance": {
        const style = item.fields.Style;
        if (style === "Fermata") pushOverlayItem(state, "!fermata!");
        else if (style === "Breath Mark") pushOverlayItem(state, "!breath!");
        else if (style) {
          const annotation = annotationText(style);
          if (annotation) pushOverlayItem(state, annotation);
        }
        break;
      }
      case "PerformanceStyle":
      case "Text": {
        const text =
          item.name === "Text" ? item.fields.Text : item.fields.Style;
        const annotation = text ? annotationText(text) : undefined;
        if (annotation) pushOverlayItem(state, annotation);
        break;
      }
      case "Flow": {
        const label = flowLabels[item.fields.Style] ?? item.fields.Style;
        const annotation = annotationText(label);
        if (annotation) pushOverlayItem(state, annotation);
        break;
      }
      case "MPC":
      case "SustainPedal":
      case "User":
        omitUnsupported(warnings, item.name);
        break;
      default:
        break;
    }
  }

  if (state.measureItems.length) finishMeasure(state, "|]");

  const label = voiceText(
    staff.properties.AddStaff?.Label ??
      staff.properties.AddStaff?.Name ??
      `Staff ${index + 1}`,
  );
  return {
    id,
    declaration: `V:${id} clef=${abcClef(initialClef)} name="${label}"`,
    body: [
      `V:${id}`,
      state.parts.join(" ").replace(/\s+/gu, " ").trim(),
      ...staffLyrics(staff).map((line) => `w:${line}`),
    ].filter((line) => line.trim()),
  };
}

function findFirst<Name extends NWCTXTMusicItem["name"]>(
  file: NWCTXTFile,
  name: Name,
): MusicFields<Name> | undefined {
  for (const staff of file.staffs) {
    const value = firstMusicValue(staff, name);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

/**
 * Converts NoteWorthy Composer text to ABC notation. This is intentionally a
 * lossy engraving conversion: NWC layout, playback automation, plugins, and
 * editor metadata have no ABC equivalent and are omitted.
 */
export function convertNwctxtToAbc(source: string): NwctxtConversionResult {
  const parsed = parseNwctxt(source) as NWCTXTFile;
  const warnings: ConversionWarnings = {
    unsupported: new Map(),
    messages: new Set(),
  };
  const keyFields = findFirst(parsed, "Key");
  const timeSignatureFields = findFirst(parsed, "TimeSig");
  const tempoFields = findFirst(parsed, "Tempo");
  const key = keyFields ? abcKey(keyFields, warnings) : "C";
  const timeSignature = timeSignatureFields
    ? abcTimeSignature(timeSignatureFields.Signature)
    : "4/4";
  const tempo = tempoFields
    ? `${abcTempoBase(tempoFields.Base)}=${tempoFields.Tempo}`
    : undefined;
  const defaults = { key, timeSignature, ...(tempo ? { tempo } : {}) };
  const voices = parsed.staffs.map((staff, index) =>
    convertStaff(staff, index, defaults, warnings),
  );
  const songInfo = parsed.properties.SongInfo;
  const lines = [
    "X:1",
    `T:${headerText(songInfo?.Title ?? "") || "Untitled"}`,
    ...(songInfo?.Author ? [`C:${headerText(songInfo.Author)}`] : []),
    `M:${timeSignature}`,
    "L:1/16",
    ...(tempo ? [`Q:${tempo}`] : []),
    `K:${key}`,
    ...voices.map((voice) => voice.declaration),
  ];
  for (const voice of voices) lines.push(...voice.body);
  return {
    abc: `${lines.join("\n")}\n`,
    warnings: warningLines(warnings),
  };
}

export function nwctxtToAbc(source: string): string {
  return convertNwctxtToAbc(source).abc;
}
