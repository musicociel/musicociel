import { parseChord, transposeChord, type Notation } from "@musicociel/chords";
import { sectionLines, sections } from "@musicociel/chordpro";
export type { Notation } from "@musicociel/chords";
import type {
  ChordProLine,
  ChordProSong,
  SongSection,
} from "@musicociel/chordpro";

export type SongDisplayMode = "lyrics" | "chords" | "score";

export function sectionsAreScoreOnly(
  songSections: readonly SongSection[],
): boolean {
  return (
    songSections.length > 0 &&
    songSections.every((section) => section.type === "abc")
  );
}

export function isScoreOnlySong(song: ChordProSong | undefined): boolean {
  return song ? sectionsAreScoreOnly(sections(song)) : false;
}

export function songDisplayModeFromStorage(
  value: string | null | undefined,
): SongDisplayMode {
  if (value === "lyrics" || value === "score") return value;
  return value == null ? "score" : "chords";
}

export interface PlaybackLyricToken {
  text: string;
  startChar: number;
  endChar: number;
  tuneIndex: number;
}

export interface LayoutSegment {
  chord?: string;
  lyrics: string;
  playbackTokens?: PlaybackLyricToken[];
}

export interface ChordLineMeasurement {
  left: number;
  top: number;
  width: number;
}

export interface ChordLineSpacing {
  segmentPaddings: number[];
  linePaddingEnd: number;
}

export function computeChordLineSpacing(
  chords: readonly ChordLineMeasurement[],
  gap: number,
  lineContentRight?: number,
): ChordLineSpacing {
  const segmentPaddings = chords.map(() => 0);
  if (chords.length === 0) return { segmentPaddings, linePaddingEnd: 0 };

  let lineShift = 0;
  let maxChordRight = -Infinity;
  for (let index = 0; index < chords.length; index += 1) {
    const current = chords[index]!;
    const currentRight = current.left + lineShift + current.width;
    if (currentRight > maxChordRight) maxChordRight = currentRight;

    const next = chords[index + 1];
    if (!next) continue;
    if (Math.abs(next.top - current.top) > 2) {
      lineShift = 0;
      maxChordRight = -Infinity;
      continue;
    }
    const overlap = current.left + current.width + gap - next.left;
    if (overlap > 0.5) {
      segmentPaddings[index] = overlap;
      lineShift += overlap;
    }
  }

  const linePaddingEnd =
    lineContentRight !== undefined && Number.isFinite(maxChordRight)
      ? Math.max(0, maxChordRight - (lineContentRight + lineShift))
      : 0;
  return {
    segmentPaddings,
    linePaddingEnd: linePaddingEnd > 0.5 ? linePaddingEnd : 0,
  };
}

export type ChordLineItem =
  | { type: "word"; lyrics: string; segments: LayoutSegment[] }
  | { type: "space"; text: string };

export function segmentLyricText(
  segment: LayoutSegment,
  items: readonly ChordLineItem[],
  itemIndex: number,
): string {
  if (segment.lyrics.trim()) return segment.lyrics;
  if (
    segment.lyrics.length > 0 &&
    itemIndex > 0 &&
    items[itemIndex - 1]?.type !== "space"
  ) {
    return "\u00a0";
  }
  return "\u200b";
}

export type ChordNameStyle = "source" | Notation;

const commentDirectives = new Set([
  "comment",
  "c",
  "ci",
  "cb",
  "comment_italic",
  "comment_box",
]);

export function chordNameStyleFromStorage(
  value: string | null,
): ChordNameStyle {
  return value === "english" || value === "german" || value === "latin"
    ? value
    : "source";
}

export function notationForChordNameStyle(
  style: ChordNameStyle,
): Notation | undefined {
  return style === "source" ? undefined : style;
}

export function defaultSongFontSize(viewportWidth: number): number {
  return viewportWidth < 640 ? 20 : 24;
}

export function songFontSizeFromStorage(
  value: string | null,
  fallback: number,
): number {
  const fontSize = value === null ? fallback : Number(value);
  if (!Number.isFinite(fontSize)) return fallback;
  return Math.min(40, Math.max(10, Math.round(fontSize)));
}

export const SCORE_ZOOM_MIN = 60;
export const SCORE_ZOOM_MAX = 200;
export const SCORE_ZOOM_STEP = 10;
export const SCORE_ZOOM_DEFAULT = 100;

export function scoreZoomFromStorage(
  value: string | null,
  fallback = SCORE_ZOOM_DEFAULT,
): number {
  const zoom = value === null ? fallback : Number(value);
  if (!Number.isFinite(zoom)) return fallback;
  const rounded = Math.round(zoom / SCORE_ZOOM_STEP) * SCORE_ZOOM_STEP;
  return Math.min(SCORE_ZOOM_MAX, Math.max(SCORE_ZOOM_MIN, rounded));
}

export function scoreZoomFactor(scoreZoom: number): number {
  return scoreZoomFromStorage(String(scoreZoom)) / 100;
}

export function scoreEngravingWidth(
  availableWidth: number,
  scoreZoom: number,
): number {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return 0;
  return availableWidth / scoreZoomFactor(scoreZoom);
}

export function scoreAbcWrap(availableWidth: number) {
  return {
    minSpacing: 1.4,
    maxSpacing: 2.5,
    preferredMeasuresPerLine: availableWidth < 560 ? 3 : 4,
  };
}

export function scoreMetadataFontFormat(
  scoreZoom: number,
): Record<string, number> {
  // Mirror abcjs defaults, inverse-scaled so page metadata keeps a constant CSS size.
  const compensation = 1 / scoreZoomFactor(scoreZoom);
  return {
    titlefont: 20 * compensation,
    subtitlefont: 16 * compensation,
    composerfont: 14 * compensation,
    footerfont: 12 * compensation,
    headerfont: 12 * compensation,
  };
}

export function projectorCommentText(
  song: ChordProSong,
  section: SongSection,
): string | undefined {
  const lines = sectionLines(song, section);
  if (lines.some((line) => line.type === "lyrics")) return undefined;
  if (
    !lines.some(
      (line) =>
        line.type === "comment" ||
        (line.type === "directive" &&
          line.name &&
          commentDirectives.has(line.name.toLowerCase())),
    )
  )
    return undefined;
  return section.label?.trim() || undefined;
}

export function layoutChordLine(line: ChordProLine): LayoutSegment[] {
  return (
    line.segments?.map((segment) => ({
      ...(segment.chord ? { chord: segment.chord } : {}),
      lyrics: segment.lyrics,
      ...("playbackTokens" in segment && Array.isArray(segment.playbackTokens)
        ? {
            playbackTokens: segment.playbackTokens as PlaybackLyricToken[],
          }
        : {}),
    })) ?? [{ lyrics: line.raw }]
  );
}

function sourcePlaybackTokens(
  segments: readonly LayoutSegment[],
): PlaybackLyricToken[] {
  return segments.flatMap((segment) => segment.playbackTokens ?? []);
}

function distributePlaybackTokens(
  sourceTokens: readonly PlaybackLyricToken[],
  items: ChordLineItem[],
): void {
  if (!sourceTokens.length) return;
  let tokenIndex = 0;
  let tokenOffset = 0;
  let aligned = true;

  const skipSeparators = () => {
    while (tokenIndex < sourceTokens.length) {
      const token = sourceTokens[tokenIndex]!;
      if (tokenOffset >= token.text.length) {
        tokenIndex += 1;
        tokenOffset = 0;
        continue;
      }
      if (/\s/u.test(token.text[tokenOffset] ?? "")) {
        tokenOffset += 1;
        continue;
      }
      break;
    }
  };

  const consume = (text: string): PlaybackLyricToken[] | undefined => {
    if (!text.trim()) return [];
    const pieces: PlaybackLyricToken[] = [];
    let remaining = text;
    while (remaining.length > 0) {
      skipSeparators();
      const token = sourceTokens[tokenIndex];
      if (!token) return undefined;
      const available = token.text.slice(tokenOffset);
      let count = 0;
      while (
        count < remaining.length &&
        count < available.length &&
        remaining[count] === available[count]
      ) {
        count += 1;
      }
      if (count === 0) return undefined;
      pieces.push({
        text: remaining.slice(0, count),
        startChar: token.startChar,
        endChar: token.endChar,
        tuneIndex: token.tuneIndex,
      });
      tokenOffset += count;
      remaining = remaining.slice(count);
    }
    return pieces;
  };

  for (const item of items) {
    if (item.type !== "word") continue;
    for (const segment of item.segments) {
      if (!aligned) return;
      const pieces = consume(segment.lyrics);
      if (!pieces) {
        aligned = false;
        return;
      }
      if (pieces.length) segment.playbackTokens = pieces;
    }
  }
}

export function layoutChordWords(line: ChordProLine): ChordLineItem[] {
  const items: ChordLineItem[] = [];
  let word: { lyrics: string; segments: LayoutSegment[] } | undefined;
  const segments = layoutChordLine(line);
  const flushWord = () => {
    if (!word) return;
    items.push({ type: "word", ...word });
    word = undefined;
  };

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    let lyrics = segment.lyrics;
    let chord = segment.chord;
    if (chord && /^\s/u.test(lyrics)) {
      flushWord();
      const whitespace = lyrics.match(/^\s+/u)?.[0] ?? "";
      items.push({
        type: "word",
        lyrics: whitespace,
        segments: [{ chord, lyrics: whitespace }],
      });
      lyrics = lyrics.slice(whitespace.length);
      chord = undefined;
    }
    if (chord && !lyrics) {
      const nextLyrics = segments
        .slice(index + 1)
        .find((next) => next.lyrics.length > 0)?.lyrics;
      if (!word || !nextLyrics || /^\s/u.test(nextLyrics)) {
        flushWord();
        items.push({
          type: "word",
          lyrics: "",
          segments: [{ chord, lyrics: "" }],
        });
      } else {
        word.segments.push({ chord, lyrics: "" });
      }
      continue;
    }
    const tokens = lyrics.match(/\s+|[^\s]+/gu) ?? [];
    for (const token of tokens) {
      if (/^\s+$/u.test(token)) {
        flushWord();
        items.push({ type: "space", text: token });
        continue;
      }
      word ??= { lyrics: "", segments: [] };
      word.lyrics += token;
      word.segments.push({
        ...(chord ? { chord } : {}),
        lyrics: token,
      });
      chord = undefined;
    }
  }
  flushWord();
  distributePlaybackTokens(sourcePlaybackTokens(segments), items);
  return items;
}

export function transposeForCapo(
  chord: string,
  semitones: number,
  capo: number,
): string {
  return transposeChord(chord, semitones - capo);
}

function parsedKey(key: string) {
  const compact = key.replace(/\s+/gu, "");
  if (latinChord(compact)) return parseChord(compact, { notation: "latin" });
  return (
    parseChord(compact) ??
    parseChord(compact, { notation: "latin" }) ??
    parseChord(compact, { notation: "german" })
  );
}

function latinChord(chord: string): boolean {
  const parsed = parseChord(chord, { notation: "latin" });
  return (
    parsed !== null &&
    [parsed.root, parsed.bass].some((note) =>
      /^(?:Do|Ré|Re|Mi|Fa|Sol|La|Si|Ti)/iu.test(note ?? ""),
    )
  );
}

function chordNotation(chord: string): Notation {
  if (latinChord(chord)) return "latin";
  if (
    parseChord(chord, { notation: "english" }) === null &&
    parseChord(chord, { notation: "german" }) !== null
  )
    return "german";
  return "english";
}

function isMinorKey(quality: string): boolean {
  return (
    quality === "-" || (quality.startsWith("m") && !quality.startsWith("maj"))
  );
}

export function compatibleKeyOptions(sourceKey?: string): string[] {
  const parsed = sourceKey ? parsedKey(sourceKey) : null;
  if (!parsed) return [];
  if (parsed && isMinorKey(parsed.quality))
    return [
      "Am",
      "Bbm",
      "Bm",
      "Cm",
      "C#m",
      "Dm",
      "Ebm",
      "Em",
      "Fm",
      "F#m",
      "Gm",
      "Abm",
    ];
  return ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
}

export function effectiveSourceKey(
  songKey?: string,
  planKey?: string,
): string | undefined {
  if (!songKey) return planKey;
  if (!planKey) return songKey;
  return compatibleKeys(songKey, planKey) ? planKey : songKey;
}

export interface KeyTransposeOption {
  value: number;
  key?: string;
  displayKey?: string;
}

export function clampKeyTranspose(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return ((((rounded + 5) % 12) + 12) % 12) - 5;
}

export function keyTransposeOptions(
  sourceKey?: string,
  display?: Notation,
): KeyTransposeOption[] {
  const compatible = compatibleKeyOptions(sourceKey);
  const keyByShift = new Map(
    compatible.map((key) => [keyTransposition(sourceKey, key), key]),
  );

  return Array.from({ length: 12 }, (_, index) => index - 5).map((value) => {
    const shift = (value + 12) % 12;
    const key = keyByShift.get(shift);
    const displayKey =
      key && sourceKey
        ? transposeChord(key, 0, {
            notation: chordNotation(key),
            outputNotation: display ?? chordNotation(sourceKey),
          })
        : undefined;
    return {
      value,
      ...(key ? { key } : {}),
      ...(displayKey ? { displayKey } : {}),
    };
  });
}

export function keyTransposeOptionLabel(
  option: KeyTransposeOption,
  originalLabel: string,
): string {
  const shift =
    option.value === 0
      ? originalLabel
      : option.value > 0
        ? `+${option.value}`
        : `−${Math.abs(option.value)}`;
  return option.displayKey ? `${option.displayKey} (${shift})` : shift;
}

function compatibleKeys(fromKey?: string, toKey?: string) {
  if (!fromKey || !toKey) return undefined;
  const from = parsedKey(fromKey);
  const to = parsedKey(toKey);
  if (!from || !to || isMinorKey(from.quality) !== isMinorKey(to.quality))
    return undefined;
  const fromPitch = from.rootPitch;
  const toPitch = to.rootPitch;
  if (fromPitch === undefined || toPitch === undefined) return undefined;
  return { from, to, fromPitch, toPitch };
}

export function keyTransposition(fromKey?: string, toKey?: string): number {
  const keys = compatibleKeys(fromKey, toKey);
  return keys ? (keys.toPitch - keys.fromPitch + 12) % 12 : 0;
}

export function transposeForKeyAndCapo(
  chord: string,
  fromKey: string | undefined,
  toKey: string | undefined,
  semitones: number,
  capo: number,
  display?: Notation,
): string {
  const transposition = keyTransposition(fromKey, toKey) + semitones - capo;
  const baseKey = toKey ?? fromKey;
  const targetKey = baseKey
    ? transposeChord(baseKey, semitones - capo, {
        notation: chordNotation(baseKey),
      })
    : undefined;
  const options = {
    ...(targetKey ? { key: targetKey } : {}),
    notation: chordNotation(chord),
    outputNotation: display ?? chordNotation(chord),
  };
  return transposeChord(chord, transposition, options);
}

export function transposeSongKey(
  key: string | undefined,
  semitones: number,
  capo: number,
  display?: Notation,
): string | undefined {
  return key
    ? transposeForKeyAndCapo(key, key, key, semitones, capo, display)
    : undefined;
}

export function displayedSongKey(
  sourceKey: string | undefined,
  overrideKey: string | undefined,
  semitones: number,
  capo: number,
  display?: Notation,
): string | undefined {
  const key =
    compatibleKeys(sourceKey, overrideKey) && overrideKey
      ? overrideKey
      : sourceKey;
  return transposeSongKey(key, semitones, capo, display);
}
