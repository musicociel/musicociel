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

interface NWCTXTNoteOptions {
  Lyric?: string | boolean;
  [key: string]: unknown;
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
      fields: {
        Dur: NWCTXTDuration;
        Pos: NWCTXTPosition;
        Opts?: NWCTXTNoteOptions;
      };
    }
  | {
      name: "Chord";
      fields: {
        Dur: NWCTXTDuration;
        Pos: NWCTXTPosition[];
        Opts?: NWCTXTNoteOptions;
        Dur2?: NWCTXTDuration;
        Pos2?: NWCTXTPosition[];
      };
    }
  | {
      name: "Rest";
      fields: { Dur: NWCTXTDuration; Opts?: NWCTXTNoteOptions };
    }
  | {
      name: "RestChord";
      fields: {
        Dur: NWCTXTDuration;
        Dur2: NWCTXTDuration;
        Pos2: NWCTXTPosition[];
        Opts?: NWCTXTNoteOptions;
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
    StaffProperties?: { Visible?: boolean };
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

function abcNotatedDuration(duration: NWCTXTDuration): string {
  const unscaledDuration = { ...duration };
  delete unscaledDuration.Triplet;
  return abcDuration(Math.round(computeDuration(unscaledDuration)));
}

function abcTupletPrefix(duration: NWCTXTDuration): string {
  return duration.Triplet === "First" ? "(3" : "";
}

function abcPitchedEvent(
  positions: readonly NWCTXTPosition[],
  duration: NWCTXTDuration,
  clefBaseNote: number,
): string {
  const length = abcNotatedDuration(duration);
  const tuplet = abcTupletPrefix(duration);
  if (positions.length === 0) return `${tuplet}z${length}`;
  const tied = positions.some((position) => position.tie) ? "-" : "";
  if (positions.length === 1) {
    return `${tuplet}${abcPitch(positions[0]!, clefBaseNote)}${length}${tied}`;
  }
  const pitches = positions
    .map((position) => abcPitch(position, clefBaseNote))
    .join("");
  return `${tuplet}[${pitches}]${length}${tied}`;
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

type LyricSlot = "lyric" | "skip";

type LyricLayer = "main" | "overlay";

interface MeasureItem {
  start: number;
  duration: number;
  content: string;
  overlayContent?: string;
  overlayDuration?: number;
  lyricSlot?: LyricSlot;
}

interface LyricLayerState {
  slurOpen: boolean;
  ties: Map<number, number>;
}

interface StaffState {
  parts: string[];
  measureItems: MeasureItem[];
  measures: MeasureItem[][];
  measureCursor: number;
  staffCursor: number;
  lyricLayers: Record<LyricLayer, LyricLayerState>;
}

function finishMeasure(state: StaffState, bar: string): void {
  const main = state.measureItems.map((item) => item.content).join(" ");
  const overlayItems = state.measureItems.filter(
    (item) => item.overlayContent && item.overlayDuration !== undefined,
  );
  let measure = main;
  if (overlayItems.length) {
    const layers: Array<{ end: number; items: MeasureItem[] }> = [];
    for (const item of overlayItems) {
      const end = item.start + item.overlayDuration!;
      const layer = layers.find((candidate) => item.start >= candidate.end);
      if (layer) {
        layer.items.push(item);
        layer.end = end;
      } else {
        layers.push({ end, items: [item] });
      }
    }
    const serializedLayers = layers.map((layer) => {
      const parts: string[] = [];
      let cursor = 0;
      for (const item of layer.items) {
        if (item.start > cursor) {
          parts.push(`x${abcDuration(item.start - cursor)}`);
        }
        parts.push(item.overlayContent!);
        cursor = item.start + item.overlayDuration!;
      }
      return parts.join(" ");
    });
    measure = `${measure} & ${serializedLayers.join(" & ")}`;
  }
  if (measure.trim()) state.parts.push(measure);
  state.parts.push(bar);
  state.measures.push([...state.measureItems]);
  state.staffCursor += state.measureCursor;
  state.measureItems = [];
  state.measureCursor = 0;
}

function pushMeasureItem(
  state: StaffState,
  durationTicksValue: number,
  content: string,
  overlay?: { durationTicks: number; content: string },
  lyricSlot?: LyricSlot,
): void {
  const item: MeasureItem = {
    start: state.measureCursor,
    duration: durationTicksValue,
    content,
    ...(lyricSlot ? { lyricSlot } : {}),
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

interface LyricToken {
  text: string;
  wordEnd: boolean;
  lineIndex: number;
  hyphenAfter?: boolean;
}

interface LyricSourceLine {
  paragraphBefore: boolean;
}

interface ParsedLyricText {
  tokens: LyricToken[];
  lines: LyricSourceLine[];
}

function endsWithUnescapedHyphen(value: string): boolean {
  if (!value.endsWith("-")) return false;
  let backslashes = 0;
  for (let index = value.length - 2; value[index] === "\\"; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
}

function logicalLyricLines(
  text: string,
): ({ text: string } & LyricSourceLine)[] {
  const lines: ({ text: string } & LyricSourceLine)[] = [];
  let current = "";
  let blankLines = 0;
  const flush = () => {
    const value = current.trim();
    if (!value) return;
    lines.push({
      text: value,
      paragraphBefore: lines.length > 0 && blankLines > 0,
    });
    current = "";
    blankLines = 0;
  };

  for (const rawLine of text.replace(/\r\n|\r/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      if (lines.length) blankLines += 1;
      continue;
    }
    current = current ? `${current}${line}` : line;
    if (!endsWithUnescapedHyphen(current.trimEnd())) flush();
  }
  flush();
  return lines;
}

function lyricTokensForLine(text: string, lineIndex: number): LyricToken[] {
  return text
    .split(/\s+/u)
    .filter(Boolean)
    .flatMap((sourceWord): LyricToken[] => {
      if (/^_+$/u.test(sourceWord)) {
        return Array.from({ length: sourceWord.length }, () => ({
          text: "*",
          wordEnd: true,
          lineIndex,
        }));
      }
      const word = sourceWord.replaceAll("\\-", "\0");
      const parts = word.split("-");
      return parts
        .map((part, index) => ({ part, index }))
        .filter(({ part }) => part)
        .map(({ part, index }) => {
          const finalPiece = index === parts.length - 1;
          const trailingHyphen = !finalPiece;
          return {
            text: part
              .replaceAll("\0", "-")
              .replaceAll("_", "~")
              .replaceAll("%", "\\%"),
            wordEnd: finalPiece || (trailingHyphen && word.endsWith("-")),
            hyphenAfter: trailingHyphen,
            lineIndex,
          };
        });
    });
}

function parseLyricText(text: string): ParsedLyricText {
  const lines = logicalLyricLines(text);
  return {
    tokens: lines.flatMap((line, lineIndex) =>
      lyricTokensForLine(line.text, lineIndex),
    ),
    lines: lines.map(({ paragraphBefore }) => ({ paragraphBefore })),
  };
}

function joinLyricTokens(tokens: LyricToken[]): string {
  let result = "";
  let previous: LyricToken | undefined;
  for (const token of tokens) {
    if (
      result &&
      (token.text === "*" || previous?.text === "*" || previous?.wordEnd)
    )
      result += " ";
    result += token.text;
    if (token.hyphenAfter && token.text !== "*") result += "-";
    previous = token;
  }
  return result;
}

interface MeasureLyricEvent {
  rest: boolean;
  slot?: LyricSlot;
}

function measureLyricEvents(measure: MeasureItem[]): MeasureLyricEvent[] {
  return measure
    .filter((item) => item.duration > 0)
    .map((item) => ({
      rest: item.lyricSlot === undefined,
      ...(item.lyricSlot ? { slot: item.lyricSlot } : {}),
    }));
}

// Ordinary ABC syllables skip rests automatically, but explicit abcjs `*`
// skips are consumed by rests too. Emit one skip for each intervening rest.
function pushLyricSkip(output: LyricToken[], restCount: number): void {
  for (let index = 0; index <= restCount; index += 1) {
    output.push({ text: "*", wordEnd: true, lineIndex: -1 });
  }
}

interface NwctxtLyricMetadata {
  paragraphBefore: boolean;
  breaks: { at: number; paragraph?: true }[];
}

interface StaffLyricLine {
  text: string;
  metadata: NwctxtLyricMetadata;
}

function staffLyrics(
  staff: NWCTXTStaff,
  measures: MeasureItem[][],
): StaffLyricLine[] {
  return staff.lyrics
    .filter((lyric) => lyric.Text.trim())
    .map((lyric, lyricIndex) => {
      const parsed = parseLyricText(lyric.Text);
      const tokens = parsed.tokens;
      const output: LyricToken[] = [];
      const lineStarts = new Map<number, number>();
      let visibleSyllables = 0;
      let tokenIndex = 0;
      let restCount = 0;
      measureLoop: for (const measure of measures) {
        for (const event of measureLyricEvents(measure)) {
          if (tokenIndex >= tokens.length) break measureLoop;
          if (event.rest) {
            restCount += 1;
            continue;
          }
          if (!event.slot) continue;
          if (event.slot === "skip") pushLyricSkip(output, restCount);
          else {
            const token = tokens[tokenIndex]!;
            if (token.text === "*") pushLyricSkip(output, restCount);
            else {
              output.push(token);
              if (!lineStarts.has(token.lineIndex))
                lineStarts.set(token.lineIndex, visibleSyllables);
              visibleSyllables += 1;
            }
            tokenIndex += 1;
          }
          restCount = 0;
        }
      }

      const startPositions: (number | undefined)[] = [];
      let nextStart: number | undefined;
      for (
        let lineIndex = parsed.lines.length - 1;
        lineIndex >= 0;
        lineIndex -= 1
      ) {
        const start = lineStarts.get(lineIndex) ?? nextStart;
        startPositions[lineIndex] = start;
        if (start !== undefined) nextStart = start;
      }
      const breaks = parsed.lines.flatMap((line, lineIndex) => {
        const at = startPositions[lineIndex];
        if (lineIndex === 0 || at === undefined) return [];
        return [
          { at, ...(line.paragraphBefore ? { paragraph: true as const } : {}) },
        ];
      });
      return {
        text: joinLyricTokens(output).trim(),
        metadata: { paragraphBefore: lyricIndex > 0, breaks },
      };
    })
    .filter((line) => line.text);
}

function lyricOptionAccepts(
  option: string | boolean | undefined,
): boolean | undefined {
  if (typeof option !== "string") return undefined;
  const normalized = option.toLowerCase();
  if (normalized === "never") return false;
  if (normalized === "always") return true;
  return undefined;
}

interface PitchedEventEvaluation {
  acceptsLyric: boolean;
  slurStart: boolean;
  slurEnd: boolean;
}

function evaluatePitchedEvent(
  layer: LyricLayerState,
  positions: NWCTXTPosition[],
  duration: NWCTXTDuration,
  start: number,
  options: NWCTXTNoteOptions | undefined,
): PitchedEventEvaluation {
  const end = start + durationTicks(duration);
  const tieBeneficiary = positions.some(
    (position) => layer.ties.get(position.position) === start,
  );
  const slurBeneficiary = layer.slurOpen;
  const startsSlur = Boolean(duration.Slur);
  const slurStart = startsSlur && !layer.slurOpen;
  const slurEnd = layer.slurOpen && !startsSlur;
  for (const [position, tieEnd] of layer.ties) {
    if (tieEnd <= start) layer.ties.delete(position);
  }
  for (const position of positions) {
    if (position.tie) layer.ties.set(position.position, end);
  }
  layer.slurOpen = startsSlur;

  const explicit = lyricOptionAccepts(options?.Lyric);
  return {
    acceptsLyric:
      explicit ?? !(duration.Grace || tieBeneficiary || slurBeneficiary),
    slurStart,
    slurEnd,
  };
}

function slurredEvent(
  event: string,
  evaluation: PitchedEventEvaluation,
): string {
  return `${evaluation.slurStart ? "(" : ""}${event}${evaluation.slurEnd ? ")" : ""}`;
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
  const state: StaffState = {
    parts: [],
    measureItems: [],
    measures: [],
    measureCursor: 0,
    staffCursor: 0,
    lyricLayers: {
      main: { slurOpen: false, ties: new Map() },
      overlay: { slurOpen: false, ties: new Map() },
    },
  };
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
        const positions = [item.fields.Pos];
        const evaluation = evaluatePitchedEvent(
          state.lyricLayers.main,
          positions,
          item.fields.Dur,
          state.staffCursor + state.measureCursor,
          item.fields.Opts,
        );
        pushMeasureItem(
          state,
          durationTicks(item.fields.Dur),
          slurredEvent(
            abcPitchedEvent(positions, item.fields.Dur, clefBaseNote),
            evaluation,
          ),
          undefined,
          evaluation.acceptsLyric ? "lyric" : "skip",
        );
        break;
      }
      case "Chord": {
        seenMusic = true;
        const start = state.staffCursor + state.measureCursor;
        const mainTicks = durationTicks(item.fields.Dur);
        const mainEvaluation = evaluatePitchedEvent(
          state.lyricLayers.main,
          item.fields.Pos,
          item.fields.Dur,
          start,
          item.fields.Opts,
        );
        const overlayEvaluation =
          item.fields.Pos2 && item.fields.Dur2
            ? evaluatePitchedEvent(
                state.lyricLayers.overlay,
                item.fields.Pos2,
                item.fields.Dur2,
                start,
                item.fields.Opts,
              )
            : undefined;
        const overlay =
          item.fields.Pos2 && item.fields.Dur2 && overlayEvaluation
            ? {
                durationTicks: durationTicks(item.fields.Dur2),
                content: slurredEvent(
                  abcPitchedEvent(
                    item.fields.Pos2,
                    item.fields.Dur2,
                    clefBaseNote,
                  ),
                  overlayEvaluation,
                ),
              }
            : undefined;
        const lyricSlot = mainEvaluation.acceptsLyric
          ? ("lyric" as const)
          : ("skip" as const);
        pushMeasureItem(
          state,
          mainTicks,
          slurredEvent(
            abcPitchedEvent(item.fields.Pos, item.fields.Dur, clefBaseNote),
            mainEvaluation,
          ),
          overlay,
          lyricSlot,
        );
        break;
      }
      case "Rest": {
        seenMusic = true;
        pushMeasureItem(
          state,
          durationTicks(item.fields.Dur),
          `${abcTupletPrefix(item.fields.Dur)}z${abcNotatedDuration(item.fields.Dur)}`,
        );
        break;
      }
      case "RestChord": {
        seenMusic = true;
        const overlayTicks = durationTicks(item.fields.Dur2);
        const evaluation = evaluatePitchedEvent(
          state.lyricLayers.overlay,
          item.fields.Pos2,
          item.fields.Dur2,
          state.staffCursor + state.measureCursor,
          item.fields.Opts,
        );
        pushMeasureItem(
          state,
          durationTicks(item.fields.Dur),
          `${abcTupletPrefix(item.fields.Dur)}z${abcNotatedDuration(item.fields.Dur)}`,
          {
            durationTicks: overlayTicks,
            content: slurredEvent(
              abcPitchedEvent(item.fields.Pos2, item.fields.Dur2, clefBaseNote),
              evaluation,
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
      ...staffLyrics(staff, state.measures).flatMap((line) => [
        `%musicociel-lyrics ${JSON.stringify(line.metadata)}`,
        `w:${line.text}`,
      ]),
    ].filter((line) => line.trim()),
  };
}

function staffSimpleFullTuneRepeatPasses(
  staff: NWCTXTStaff,
): number | undefined {
  let seenMusic = false;
  let repeatOpenAfterMusic = false;
  let closeSeen = false;
  let passes: number | undefined;
  for (const item of staff.music) {
    if (
      item.name === "Note" ||
      item.name === "Chord" ||
      item.name === "Rest" ||
      item.name === "RestChord"
    ) {
      if (closeSeen) return undefined;
      seenMusic = true;
      continue;
    }
    if (item.name === "Ending" || item.name === "Flow") return undefined;
    if (item.name !== "Bar") continue;
    if (item.fields.Style === "LocalRepeatOpen") {
      if (closeSeen) return undefined;
      if (seenMusic) repeatOpenAfterMusic = true;
      continue;
    }
    if (item.fields.Style !== "LocalRepeatClose") continue;
    if (closeSeen || repeatOpenAfterMusic) return undefined;
    closeSeen = true;
    passes = Math.max(1, Math.round(item.fields.Repeat ?? 2));
  }
  return seenMusic && closeSeen ? passes : undefined;
}

function simpleFullTuneRepeatPasses(file: NWCTXTFile): number | undefined {
  const counts = file.staffs
    .filter((staff) => staff.properties.StaffProperties?.Visible !== false)
    .map(staffSimpleFullTuneRepeatPasses)
    .filter((count) => count !== undefined);
  if (!counts.length || counts.some((count) => count !== counts[0]))
    return undefined;
  return counts[0];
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
  const voices = parsed.staffs.flatMap((staff, index) =>
    staff.properties.StaffProperties?.Visible === false
      ? []
      : [convertStaff(staff, index, defaults, warnings)],
  );
  const repeatPasses = simpleFullTuneRepeatPasses(parsed);
  const songInfo = parsed.properties.SongInfo;
  const lines = [
    "X:1",
    `T:${headerText(songInfo?.Title ?? "") || "Untitled"}`,
    ...(songInfo?.Author ? [`C:${headerText(songInfo.Author)}`] : []),
    `M:${timeSignature}`,
    "L:1/16",
    ...(tempo ? [`Q:${tempo}`] : []),
    `K:${key}`,
    ...(repeatPasses !== undefined && repeatPasses !== 2
      ? [`%musicociel-repeat-passes ${repeatPasses}`]
      : []),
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
