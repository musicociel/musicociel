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
  Stem?: string | boolean;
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

function unscaledDurationTicks(duration: NWCTXTDuration): number {
  const unscaledDuration = { ...duration };
  delete unscaledDuration.Triplet;
  return Math.round(computeDuration(unscaledDuration));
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
  return abcDuration(unscaledDurationTicks(duration));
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
  if (!sharps && !flats) return key.Tonic === "A" ? "Am" : "C";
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

interface MeasureItem {
  start: number;
  duration: number;
  content: string;
  lyricSlot?: LyricSlot;
}

interface VoiceLayerState {
  slurOpen: boolean;
  ties: Map<number, number>;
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
  layer: VoiceLayerState,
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

interface VoiceEvent {
  start: number;
  duration: number;
  positions: readonly NWCTXTPosition[];
  durationSpec: NWCTXTDuration;
  rest: boolean;
  slurStart: boolean;
  slurEnd: boolean;
  measureIndex: number;
  end?: number;
  altered?: boolean;
  tupletCount?: number;
}

interface MeasureDecoration {
  start: number;
  order: number;
  upper?: string;
  lower?: string;
}

interface ConvertedMeasure {
  duration: number;
  bar: string;
  upper: VoiceEvent[];
  lower: VoiceEvent[];
  decorations: MeasureDecoration[];
  lyricItems: MeasureItem[];
}

interface StaffConversionState {
  measures: ConvertedMeasure[];
  current: ConvertedMeasure;
  measureCursor: number;
  staffCursor: number;
  clefBaseNote: number;
  seenMusic: boolean;
  decorationOrder: number;
  upperVoiceLayer: VoiceLayerState;
  lowerVoiceLayer: VoiceLayerState;
  lyricLayer: VoiceLayerState;
}

function emptyMeasure(): ConvertedMeasure {
  return {
    duration: 0,
    bar: "|",
    upper: [],
    lower: [],
    decorations: [],
    lyricItems: [],
  };
}

function finishConvertedMeasure(
  state: StaffConversionState,
  bar: string,
): void {
  state.current.duration = state.measureCursor;
  state.current.bar = bar;
  state.measures.push(state.current);
  state.staffCursor += state.measureCursor;
  state.measureCursor = 0;
  state.current = emptyMeasure();
}

function pushDecoration(
  state: StaffConversionState,
  decoration: { upper?: string; lower?: string; both?: string },
): void {
  state.current.decorations.push({
    start: state.measureCursor,
    order: state.decorationOrder++,
    ...(decoration.upper ? { upper: decoration.upper } : {}),
    ...(decoration.lower ? { lower: decoration.lower } : {}),
    ...(decoration.both
      ? { upper: decoration.both, lower: decoration.both }
      : {}),
  });
}

function abcPitchCore(
  positions: readonly NWCTXTPosition[],
  clefBaseNote: number,
): string {
  const pitches = positions
    .map((position) => abcPitch(position, clefBaseNote))
    .join("");
  return positions.length === 1 ? pitches : `[${pitches}]`;
}

function makePitchedEvent(
  state: StaffConversionState,
  layer: VoiceLayerState,
  positions: readonly NWCTXTPosition[],
  duration: NWCTXTDuration,
  options: NWCTXTNoteOptions | undefined,
): { event: VoiceEvent; acceptsLyric: boolean } {
  const start = state.measureCursor;
  const absoluteStart = state.staffCursor + start;
  const evaluation = evaluatePitchedEvent(
    layer,
    [...positions],
    duration,
    absoluteStart,
    options,
  );
  return {
    event: {
      start,
      duration: durationTicks(duration),
      positions,
      durationSpec: duration,
      rest: false,
      slurStart: evaluation.slurStart,
      slurEnd: evaluation.slurEnd,
      measureIndex: state.measures.length,
    },
    acceptsLyric: evaluation.acceptsLyric,
  };
}

function makeRestEvent(
  state: StaffConversionState,
  duration: NWCTXTDuration,
): VoiceEvent {
  return {
    start: state.measureCursor,
    duration: durationTicks(duration),
    positions: [],
    durationSpec: duration,
    rest: true,
    slurStart: false,
    slurEnd: false,
    measureIndex: state.measures.length,
  };
}

function pushStreamEvent(
  state: StaffConversionState,
  event: VoiceEvent,
  voice: "upper" | "lower",
  lyricSlot?: LyricSlot,
): void {
  state.current[voice].push(event);
  state.current.lyricItems.push({
    start: event.start,
    duration: event.duration,
    content: "",
    ...(lyricSlot ? { lyricSlot } : {}),
  });
  state.measureCursor += event.duration;
}

function stemDirection(
  options: NWCTXTNoteOptions | undefined,
): "up" | "down" | undefined {
  if (typeof options?.Stem !== "string") return undefined;
  const normalized = options.Stem.toLowerCase();
  if (normalized === "up") return "up";
  if (normalized === "down") return "down";
  return undefined;
}

function voiceForStem(stem: "up" | "down"): "upper" | "lower" {
  return stem === "down" ? "lower" : "upper";
}

function oppositeVoice(voice: "upper" | "lower"): "upper" | "lower" {
  return voice === "upper" ? "lower" : "upper";
}

// NWCTXT has no explicit voice numbers; in split-stem measures the stem
// direction is the only indication of which layer single notes belong to.
function splitStemMeasures(staff: NWCTXTStaff): ReadonlySet<number> {
  const measures = new Set<number>();
  let measureIndex = 0;
  for (const item of staff.music) {
    if (
      (item.name === "Chord" && item.fields.Pos2 && item.fields.Dur2) ||
      item.name === "RestChord"
    ) {
      measures.add(measureIndex);
    } else if (item.name === "Bar") {
      measureIndex += 1;
    }
  }
  return measures;
}

function makePrimaryPitchedEvent(
  state: StaffConversionState,
  voice: "upper" | "lower",
  positions: readonly NWCTXTPosition[],
  duration: NWCTXTDuration,
  options: NWCTXTNoteOptions | undefined,
): { event: VoiceEvent; acceptsLyric: boolean } {
  const start = state.measureCursor;
  const absoluteStart = state.staffCursor + start;
  const lyricEvaluation = evaluatePitchedEvent(
    state.lyricLayer,
    [...positions],
    duration,
    absoluteStart,
    options,
  );
  const { event } = makePitchedEvent(
    state,
    voice === "upper" ? state.upperVoiceLayer : state.lowerVoiceLayer,
    positions,
    duration,
    options,
  );
  return { event, acceptsLyric: lyricEvaluation.acceptsLyric };
}

function staffMeasureStarts(measures: readonly ConvertedMeasure[]): number[] {
  const starts: number[] = [];
  let cursor = 0;
  for (const measure of measures) {
    starts.push(cursor);
    cursor += measure.duration;
  }
  return starts;
}

function normalizeVoiceEvents(
  measures: readonly ConvertedMeasure[],
  voice: "upper" | "lower",
  warnings: ConversionWarnings,
): VoiceEvent[][] {
  const starts = staffMeasureStarts(measures);
  const events = measures.flatMap((measure, measureIndex) =>
    measure[voice].map((event) => ({
      ...event,
      measureIndex,
      end: (starts[measureIndex] ?? 0) + event.start + event.duration,
    })),
  );
  events.sort(
    (left, right) =>
      (starts[left.measureIndex] ?? 0) +
      left.start -
      ((starts[right.measureIndex] ?? 0) + right.start),
  );

  for (const [index, event] of events.entries()) {
    const start = (starts[event.measureIndex] ?? 0) + event.start;
    const measureEnd =
      (starts[event.measureIndex] ?? 0) +
      measures[event.measureIndex]!.duration;
    if ((event.end ?? start) > measureEnd) event.altered = true;
    for (let nextIndex = index + 1; nextIndex < events.length; nextIndex += 1) {
      const next = events[nextIndex]!;
      const nextStart = (starts[next.measureIndex] ?? 0) + next.start;
      if (nextStart <= start) continue;
      if (nextStart < (event.end ?? start)) {
        event.end = nextStart;
        event.altered = true;
        warnings.messages.add(
          "Overlapping split-stem notes were shortened in ABC conversion",
        );
      }
      break;
    }
  }

  const groups: VoiceEvent[][] = [];
  let group: VoiceEvent[] = [];
  const closeGroup = () => {
    if (group.length) groups.push(group);
    group = [];
  };
  for (const event of events) {
    const marker = event.durationSpec.Triplet;
    if (!marker) {
      closeGroup();
      continue;
    }
    if (marker === "First" && group.length) closeGroup();
    if (!group.length) group = [];
    group.push(event);
    if (marker === "End") closeGroup();
  }
  closeGroup();
  for (const tuplet of groups) {
    if (tuplet.some((event) => event.altered)) continue;
    tuplet[0]!.tupletCount = tuplet.length;
  }

  return measures.map((measure, measureIndex) => {
    const measureStart = starts[measureIndex] ?? 0;
    const measureEnd = measureStart + measure.duration;
    return events.filter((event) => {
      const start = (starts[event.measureIndex] ?? 0) + event.start;
      return start < measureEnd && (event.end ?? start) > measureStart;
    });
  });
}

interface VoiceSegment {
  start: number;
  end: number;
  event: VoiceEvent;
  first: boolean;
  last: boolean;
}

function hiddenRest(duration: number): string | undefined {
  const ticks = Math.round(duration);
  return ticks > 0 ? `x${abcDuration(ticks)}` : undefined;
}

function serializeVoiceSegment(
  segment: VoiceSegment,
  clefBaseNote: number,
): string | undefined {
  const duration =
    Math.round((segment.end - segment.start) * 1_000_000) / 1_000_000;
  if (duration <= 0) return undefined;
  const event = segment.event;
  const full = segment.first && segment.last && !event.altered;
  const length = full
    ? abcNotatedDuration(event.durationSpec)
    : abcDuration(Math.round(duration));
  const tuplet =
    full && segment.first && event.tupletCount
      ? `(3:2:${event.tupletCount}`
      : "";
  const slurStart = !event.rest && segment.first && event.slurStart ? "(" : "";
  const tied =
    !event.rest &&
    (!segment.last || event.positions.some((position) => position.tie))
      ? "-"
      : "";
  const slurEnd = !event.rest && segment.last && event.slurEnd ? ")" : "";
  const core = event.rest ? "z" : abcPitchCore(event.positions, clefBaseNote);
  return `${tuplet}${slurStart}${core}${length}${tied}${slurEnd}`;
}

function serializeVoiceMeasure(
  measure: ConvertedMeasure,
  events: readonly VoiceEvent[],
  decorations: readonly MeasureDecoration[],
  voice: "upper" | "lower",
  clefBaseNote: number,
): string {
  const segments: VoiceSegment[] = [];
  for (const event of events) {
    const item = event as VoiceEvent & {
      serializationStart?: number;
      serializationEnd?: number;
      serializationFirst?: boolean;
      serializationLast?: boolean;
    };
    segments.push({
      start: item.serializationStart ?? event.start,
      end: item.serializationEnd ?? event.start + event.duration,
      event,
      first: item.serializationFirst ?? true,
      last: item.serializationLast ?? true,
    });
  }
  type OutputItem =
    | { kind: "segment"; start: number; order: number; segment: VoiceSegment }
    | { kind: "decoration"; start: number; order: number; text: string };
  const outputItems: OutputItem[] = [
    ...segments.map((segment, order) => ({
      kind: "segment" as const,
      start: segment.start,
      order: order + 1_000_000,
      segment,
    })),
    ...decorations.flatMap((decoration) => {
      const text = decoration[voice];
      return text
        ? [
            {
              kind: "decoration" as const,
              start: decoration.start,
              order: decoration.order,
              text,
            },
          ]
        : [];
    }),
  ].sort((left, right) =>
    left.start !== right.start
      ? left.start - right.start
      : left.order - right.order,
  );

  const tokens: string[] = [];
  let cursor = 0;
  for (const item of outputItems) {
    if (item.start > cursor) {
      const filler = hiddenRest(item.start - cursor);
      if (filler) tokens.push(filler);
      cursor = item.start;
    }
    if (item.kind === "decoration") {
      tokens.push(item.text);
      continue;
    }
    if (item.segment.end <= cursor) continue;
    const serialized = serializeVoiceSegment(item.segment, clefBaseNote);
    if (serialized) {
      tokens.push(serialized);
      cursor = Math.max(cursor, item.segment.end);
    }
  }
  if (measure.duration > cursor) {
    const filler = hiddenRest(measure.duration - cursor);
    if (filler) tokens.push(filler);
  }
  return tokens.join(" ").replace(/\s+/gu, " ").trim();
}

function serializeStaffVoice(
  measures: readonly ConvertedMeasure[],
  voice: "upper" | "lower",
  warnings: ConversionWarnings,
  clefBaseNote: number,
): string[] {
  const normalized = normalizeVoiceEvents(measures, voice, warnings);
  const starts = staffMeasureStarts(measures);
  return measures.map((measure, measureIndex) => {
    const measureStart = starts[measureIndex] ?? 0;
    const measureEnd = measureStart + measure.duration;
    const events = normalized[measureIndex]!.map((event) => {
      const absoluteStart = (starts[event.measureIndex] ?? 0) + event.start;
      const absoluteEnd = event.end ?? absoluteStart + event.duration;
      const start = Math.max(absoluteStart, measureStart) - measureStart;
      const end = Math.min(absoluteEnd, measureEnd) - measureStart;
      return {
        ...event,
        serializationStart: start,
        serializationEnd: end,
        serializationFirst: absoluteStart >= measureStart,
        serializationLast: absoluteEnd <= measureEnd,
      };
    });
    const music = serializeVoiceMeasure(
      measure,
      events,
      measure.decorations,
      voice,
      clefBaseNote,
    );
    return [music, measure.bar].filter(Boolean).join(" ");
  });
}

interface ConvertedVoice {
  id: string;
  declaration: string;
  body: string[];
  mixerName?: string;
}

interface ConvertedStaff {
  voices: ConvertedVoice[];
  scoreToken: string;
}

function convertStaff(
  staff: NWCTXTStaff,
  index: number,
  defaults: { key: string; timeSignature: string; tempo?: string },
  warnings: ConversionWarnings,
  voiceIds: { next: number },
): ConvertedStaff {
  const initialClef =
    firstMusicValue(staff, "Clef") ??
    ({ Type: "Treble" } satisfies NWCTXTClefFields);
  const hasLowerVoice = staff.music.some(
    (item) =>
      (item.name === "Chord" && item.fields.Pos2 && item.fields.Dur2) ||
      item.name === "RestChord",
  );
  const splitMeasures = splitStemMeasures(staff);
  const state: StaffConversionState = {
    measures: [],
    current: emptyMeasure(),
    measureCursor: 0,
    staffCursor: 0,
    clefBaseNote: clefToBaseNote(initialClef),
    seenMusic: false,
    decorationOrder: 0,
    upperVoiceLayer: { slurOpen: false, ties: new Map() },
    lowerVoiceLayer: { slurOpen: false, ties: new Map() },
    lyricLayer: { slurOpen: false, ties: new Map() },
  };

  for (const item of staff.music) {
    switch (item.name) {
      case "Clef": {
        const clef = item.fields;
        state.clefBaseNote = clefToBaseNote(clef);
        if (state.seenMusic)
          pushDecoration(state, { both: `[K:clef=${abcClef(clef)}]` });
        break;
      }
      case "Key": {
        const key = abcKey(item.fields, warnings);
        if (state.seenMusic || key !== defaults.key)
          pushDecoration(state, { both: `[K:${key}]` });
        break;
      }
      case "TimeSig": {
        const timeSignature = abcTimeSignature(item.fields.Signature);
        if (state.seenMusic || timeSignature !== defaults.timeSignature)
          pushDecoration(state, { both: `[M:${timeSignature}]` });
        break;
      }
      case "Tempo": {
        const tempo = `[Q:${abcTempoBase(item.fields.Base)}=${item.fields.Tempo}]`;
        const defaultTempo = `[Q:${defaults.tempo ?? ""}]`;
        if (state.seenMusic || tempo !== defaultTempo)
          pushDecoration(state, { both: tempo });
        break;
      }
      case "Note": {
        state.seenMusic = true;
        const stem = stemDirection(item.fields.Opts);
        const voice =
          stem && splitMeasures.has(state.measures.length)
            ? voiceForStem(stem)
            : "upper";
        const positions = [item.fields.Pos];
        const { event, acceptsLyric } = makePrimaryPitchedEvent(
          state,
          voice,
          positions,
          item.fields.Dur,
          item.fields.Opts,
        );
        pushStreamEvent(state, event, voice, acceptsLyric ? "lyric" : "skip");
        break;
      }
      case "Chord": {
        state.seenMusic = true;
        const stem = stemDirection(item.fields.Opts);
        const primaryVoice =
          stem && splitMeasures.has(state.measures.length)
            ? voiceForStem(stem)
            : "upper";
        const secondaryVoice = oppositeVoice(primaryVoice);
        const { event, acceptsLyric } = makePrimaryPitchedEvent(
          state,
          primaryVoice,
          item.fields.Pos,
          item.fields.Dur,
          item.fields.Opts,
        );
        const secondaryDuration =
          item.fields.Dur2 &&
          item.fields.Dur.Triplet &&
          !item.fields.Dur2.Triplet &&
          unscaledDurationTicks(item.fields.Dur) ===
            unscaledDurationTicks(item.fields.Dur2)
            ? { ...item.fields.Dur2, Triplet: item.fields.Dur.Triplet }
            : item.fields.Dur2;
        const secondary =
          item.fields.Pos2 && secondaryDuration
            ? makePitchedEvent(
                state,
                secondaryVoice === "upper"
                  ? state.upperVoiceLayer
                  : state.lowerVoiceLayer,
                item.fields.Pos2,
                secondaryDuration,
                item.fields.Opts,
              ).event
            : undefined;
        if (secondary) state.current[secondaryVoice].push(secondary);
        pushStreamEvent(
          state,
          event,
          primaryVoice,
          acceptsLyric ? "lyric" : "skip",
        );
        break;
      }
      case "Rest": {
        state.seenMusic = true;
        pushStreamEvent(state, makeRestEvent(state, item.fields.Dur), "upper");
        break;
      }
      case "RestChord": {
        state.seenMusic = true;
        const upper = makeRestEvent(state, item.fields.Dur);
        const lower = makePitchedEvent(
          state,
          state.lowerVoiceLayer,
          item.fields.Pos2,
          item.fields.Dur2,
          item.fields.Opts,
        ).event;
        state.current.lower.push(lower);
        pushStreamEvent(state, upper, "upper");
        break;
      }
      case "Bar":
        finishConvertedMeasure(state, abcBar(item.fields));
        break;
      case "Ending": {
        const endings = (item.fields.Endings ?? []).filter(
          (ending): ending is number => typeof ending === "number",
        );
        pushDecoration(state, {
          both: `[${endings.join(",") || "1"}`,
        });
        break;
      }
      case "Dynamic":
        pushDecoration(state, { upper: `!${item.fields.Style}!` });
        break;
      case "TempoVariance": {
        const style = item.fields.Style;
        if (style === "Fermata") pushDecoration(state, { upper: "!fermata!" });
        else if (style === "Breath Mark")
          pushDecoration(state, { upper: "!breath!" });
        else if (style) {
          const annotation = annotationText(style);
          if (annotation) pushDecoration(state, { upper: annotation });
        }
        break;
      }
      case "PerformanceStyle":
      case "Text": {
        const text =
          item.name === "Text" ? item.fields.Text : item.fields.Style;
        const annotation = text ? annotationText(text) : undefined;
        if (annotation) pushDecoration(state, { upper: annotation });
        break;
      }
      case "Flow": {
        const label = flowLabels[item.fields.Style] ?? item.fields.Style;
        const annotation = annotationText(label);
        if (annotation) pushDecoration(state, { upper: annotation });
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

  if (
    state.measureCursor ||
    state.current.upper.length ||
    state.current.lower.length ||
    state.current.decorations.length
  ) {
    finishConvertedMeasure(state, "|]");
  }

  const label = voiceText(
    staff.properties.AddStaff?.Label ??
      staff.properties.AddStaff?.Name ??
      `Staff ${index + 1}`,
  );
  const upperId = `${voiceIds.next++}`;
  const upperMusic = serializeStaffVoice(
    state.measures,
    "upper",
    warnings,
    clefToBaseNote(initialClef),
  );
  const upperLyrics = staffLyrics(
    staff,
    state.measures.map((measure) => measure.lyricItems),
  );
  const voices: ConvertedVoice[] = [
    {
      id: upperId,
      declaration: `V:${upperId} clef=${abcClef(initialClef)} name="${label}"`,
      body: [
        `V:${upperId}`,
        upperMusic.join(" ").replace(/\s+/gu, " ").trim(),
        ...upperLyrics.flatMap((line) => [
          `%musicociel-lyrics ${JSON.stringify(line.metadata)}`,
          `w:${line.text}`,
        ]),
      ].filter((line) => line.trim()),
    },
  ];
  if (!hasLowerVoice) {
    return { voices, scoreToken: upperId };
  }

  const lowerId = `${voiceIds.next++}`;
  const lowerMusic = serializeStaffVoice(
    state.measures,
    "lower",
    warnings,
    clefToBaseNote(initialClef),
  );
  voices.push({
    id: lowerId,
    declaration: `V:${lowerId} clef=${abcClef(initialClef)}`,
    mixerName: `${label} lower`,
    body: [
      `V:${lowerId}`,
      lowerMusic.join(" ").replace(/\s+/gu, " ").trim(),
    ].filter((line) => line.trim()),
  });
  return { voices, scoreToken: `(${upperId} ${lowerId})` };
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
  const voiceIds = { next: 1 };
  const convertedStaves = parsed.staffs.flatMap((staff, index) =>
    staff.properties.StaffProperties?.Visible === false
      ? []
      : [convertStaff(staff, index, defaults, warnings, voiceIds)],
  );
  const voices = convertedStaves.flatMap((staff) => staff.voices);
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
    ...(convertedStaves.length
      ? [
          `%%score ${convertedStaves.map((staff) => staff.scoreToken).join(" ")}`,
        ]
      : []),
    ...(repeatPasses !== undefined && repeatPasses !== 2
      ? [`%musicociel-repeat-passes ${repeatPasses}`]
      : []),
    ...voices.flatMap((voice, index) =>
      voice.mixerName
        ? [
            `%musicociel-voice-name ${JSON.stringify({ index, name: voice.mixerName })}`,
          ]
        : [],
    ),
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
