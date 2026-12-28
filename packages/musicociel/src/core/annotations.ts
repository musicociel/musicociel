import {
  sectionLines,
  sections,
  type ChordProLine,
  type ChordProSong,
} from "@musicociel/chordpro";
import { keyDistance, transposeChord } from "@musicociel/chords";
import type { Annotation, AnnotationAnchor } from "@musicociel/format";
import { sha256 } from "@musicociel/publication/client";

export interface SongLine {
  section: number;
  line: number;
  label: string;
  text: string;
  source: ChordProLine;
}

export function songLines(song: ChordProSong): SongLine[] {
  return sections(song).flatMap((section) =>
    sectionLines(song, section).flatMap((source, line) =>
      source.type === "lyrics"
        ? [
            {
              section: section.index,
              line,
              label: section.label || section.type,
              text: (source.segments ?? [])
                .map((segment) => segment.lyrics)
                .join(""),
              source,
            },
          ]
        : [],
    ),
  );
}

export function normalizeLyrics(song: ChordProSong): string {
  return songLines(song)
    .map((line) => line.text.normalize("NFC").toLowerCase())
    .map((text) => text.replace(/[^\p{L}\p{N}]+/gu, " ").trim())
    .filter(Boolean)
    .join("\n");
}

export function inlineNotesKey(song: ChordProSong, entryId?: string): string {
  const safe = entryId?.replace(/[^A-Za-z0-9_-]/gu, "-");
  return safe || sha256(new TextEncoder().encode(normalizeLyrics(song)));
}

export function songNotesPath(library: string, path: string): string {
  return `notes/${library.replaceAll(":", "-")}/${path}.musicociel`;
}

export function inlineNotesPath(key: string): string {
  return `_inline/${key}.musicociel`;
}

const CONTEXT = 24;

export function createAnchor(
  song: ChordProSong,
  target: SongLine,
  start = 0,
  end = target.text.length,
): AnnotationAnchor {
  const lines = songLines(song);
  const index = lines.findIndex((line) => line.source === target.source);
  const before = lines
    .slice(Math.max(0, index - 2), index)
    .map((line) => line.text);
  const after = lines.slice(index + 1, index + 3).map((line) => line.text);
  const exact = target.text.slice(start, end);
  return {
    position: { section: target.section, line: target.line },
    label: target.label,
    ...(exact.trim()
      ? {
          quote: {
            exact,
            prefix: [...before, target.text.slice(0, start)]
              .join("\n")
              .slice(-CONTEXT),
            suffix: [target.text.slice(end), ...after]
              .join("\n")
              .slice(0, CONTEXT),
          },
        }
      : {}),
  };
}

function bigrams(text: string): string[] {
  const value = text.toLowerCase().replace(/\s+/gu, " ").trim();
  return Array.from({ length: Math.max(0, value.length - 1) }, (_, index) =>
    value.slice(index, index + 2),
  );
}

/** Share of the quote's letter pairs found in the text, weighted by length. */
export function similarity(quote: string, text: string): number {
  if (quote === text) return 1;
  const wanted = bigrams(quote);
  const available = bigrams(text);
  if (!wanted.length || !available.length) return 0;
  const total = wanted.length + available.length;
  let shared = 0;
  for (const pair of wanted) {
    const index = available.indexOf(pair);
    if (index < 0) continue;
    available.splice(index, 1);
    shared += 1;
  }
  return (2 * shared) / total;
}

export interface AnchorMatch {
  line: SongLine;
  start: number;
  end: number;
}

function commonSuffix(a: string, b: string): number {
  let length = 0;
  while (length < a.length && a.at(-1 - length) === b.at(-1 - length))
    length += 1;
  return length;
}

function commonPrefix(a: string, b: string): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length += 1;
  return length;
}

const FUZZY = 0.6;
const WEAK = 0.3;

export function reanchor(
  song: ChordProSong,
  anchor: AnnotationAnchor,
): AnchorMatch | undefined {
  const lines = songLines(song);
  const { quote, label, position } = anchor;
  const sameLabel = (line: SongLine) =>
    label ? line.label === label : line.section === position.section;
  const distance = (line: SongLine) =>
    Math.abs(line.section - position.section) * 1000 +
    Math.abs(line.line - position.line);
  const whole = (line: SongLine) => ({ line, start: 0, end: line.text.length });
  const atPosition = lines.find(
    (line) => sameLabel(line) && line.line === position.line,
  );
  if (!quote) return atPosition && whole(atPosition);

  const text = lines.map((line) => line.text).join("\n");
  let offset = 0;
  const found: (AnchorMatch & { score: number })[] = [];
  for (const line of lines) {
    for (
      let start = line.text.indexOf(quote.exact);
      start >= 0;
      start = line.text.indexOf(quote.exact, start + 1)
    ) {
      const at = offset + start;
      found.push({
        line,
        start,
        end: start + quote.exact.length,
        score:
          commonSuffix(quote.prefix, text.slice(0, at)) +
          commonPrefix(quote.suffix, text.slice(at + quote.exact.length)),
      });
    }
    offset += line.text.length + 1;
  }
  found.sort(
    (a, b) =>
      b.score - a.score ||
      Number(sameLabel(b.line)) - Number(sameLabel(a.line)) ||
      distance(a.line) - distance(b.line),
  );
  const best = found[0];
  if (best) return { line: best.line, start: best.start, end: best.end };

  const fuzzy = lines
    .filter(sameLabel)
    .map((line) => ({ line, score: similarity(quote.exact, line.text) }))
    .sort(
      (a, b) => b.score - a.score || distance(a.line) - distance(b.line),
    )[0];
  if (fuzzy && fuzzy.score >= FUZZY) return whole(fuzzy.line);
  if (atPosition && similarity(quote.exact, atPosition.text) >= WEAK)
    return whole(atPosition);
  return undefined;
}

export function transposeAnnotation(
  annotation: Annotation,
  songKey: string | undefined,
): Annotation {
  const { baseKey, chord, replaces } = annotation;
  if (annotation.type !== "chord" || !chord || !baseKey || !songKey)
    return annotation;
  let steps: number;
  try {
    steps = keyDistance(baseKey, songKey);
  } catch {
    return annotation;
  }
  if (!steps) return annotation;
  const transpose = (value: string) =>
    transposeChord(value, steps, { key: songKey });
  return {
    ...annotation,
    chord: transpose(chord),
    ...(replaces ? { replaces: transpose(replaces) } : {}),
  };
}

export interface PlacedAnnotation {
  annotation: Annotation;
  match?: AnchorMatch;
}

export function placeAnnotation(
  song: ChordProSong,
  annotation: Annotation,
  songKey: string | undefined,
): PlacedAnnotation {
  const match = reanchor(song, annotation.anchor);
  return {
    annotation: transposeAnnotation(annotation, songKey),
    ...(match ? { match } : {}),
  };
}

export function mergeById<T extends { annotation: Annotation }>(
  items: readonly T[],
): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    const current = byId.get(item.annotation.id);
    if (!current || current.annotation.updated < item.annotation.updated)
      byId.set(item.annotation.id, item);
  }
  return [...byId.values()];
}
