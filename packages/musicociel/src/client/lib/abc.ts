import { parseChord, transposeChord, type Notation } from "@musicociel/chords";
import { clampKeyTranspose, keyTransposition } from "./song-layout.js";

const abcHeaderLinePattern = /^[A-Za-z]:/;
const abcPositionalAnnotationPattern = /^[\^_<>@]/;
const abcQuotedPattern = /"([^"\r\n]*)"/g;

function stripAbcComment(line: string): string {
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === "\\" && index + 1 < line.length) {
      index += 1;
      continue;
    }
    if (line[index] === "%") return line.slice(0, index);
  }
  return line;
}

function cleanAbcAlignedLyrics(text: string): string {
  return text
    .replaceAll("\\-", "\0")
    .replaceAll("\\%", "%")
    .replaceAll("~", " ")
    .replace(/[*_|]/g, " ")
    .replace(/\s*-\s*/g, "")
    .replaceAll("\0", "-")
    .replace(/\s+/gu, " ")
    .trim();
}

export function extractAbcLyrics(abcSource: string): string[] {
  const rawLines = abcSource.split(/\r\n|\n\r|\r|\n/);
  const verseGroups: string[][] = [];
  const endLyrics: string[] = [];
  let verseIndex = 0;
  let pendingAligned: string | undefined;

  const flushAligned = () => {
    if (pendingAligned === undefined) return;
    const cleaned = cleanAbcAlignedLyrics(pendingAligned);
    pendingAligned = undefined;
    if (cleaned) {
      const group = (verseGroups[verseIndex] ??= []);
      group.push(cleaned);
    }
    verseIndex += 1;
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (pendingAligned !== undefined) {
      const body = stripAbcComment(trimmed);
      if (body.endsWith("\\")) {
        pendingAligned += ` ${body.slice(0, -1)}`;
        continue;
      }
      pendingAligned += ` ${body}`;
      flushAligned();
      continue;
    }

    if (/^w:/u.test(trimmed)) {
      const body = stripAbcComment(trimmed.slice(2));
      if (body.endsWith("\\")) {
        pendingAligned = body.slice(0, -1);
      } else {
        pendingAligned = body;
        flushAligned();
      }
      continue;
    }

    if (/^W:/u.test(trimmed)) {
      const body = stripAbcComment(trimmed.slice(2))
        .replaceAll("\\%", "%")
        .trim();
      if (body) endLyrics.push(body);
      continue;
    }

    if (!trimmed || trimmed.startsWith("%")) continue;
    if (abcHeaderLinePattern.test(trimmed)) continue;
    verseIndex = 0;
  }

  flushAligned();
  return [...verseGroups.flat(), ...endLyrics];
}

export function abcTransposition(
  sourceKey: string | undefined,
  targetKey: string | undefined,
  semitones: number,
  capo: number,
): number {
  const rawShift = keyTransposition(sourceKey, targetKey) + semitones - capo;
  return clampKeyTranspose(rawShift);
}

function detectChordNotation(chord: string): Notation | undefined {
  const trimmed = chord.trim();
  if (!trimmed) return undefined;
  const latin = parseChord(trimmed, { notation: "latin" });
  if (
    latin &&
    [latin.root, latin.bass].some((note) =>
      /^(?:Do|Ré|Re|Mi|Fa|Sol|La|Si|Ti)/iu.test(note ?? ""),
    )
  ) {
    return "latin";
  }
  if (parseChord(trimmed, { notation: "english" })) return "english";
  if (parseChord(trimmed, { notation: "german" })) return "german";
  return undefined;
}

export function prepareAbcForRender(
  abcSource: string,
  displayNotation?: Notation,
): { abc: string; chordOutputNotation: Notation | undefined } {
  let detectedNonEnglish: Notation | undefined;
  const lines = abcSource.split(/\r\n|\n\r|\r|\n/);
  const rewritten = lines.map((line) => {
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith("%") ||
      abcHeaderLinePattern.test(trimmed)
    ) {
      return line;
    }
    return line.replace(abcQuotedPattern, (whole, content: string) => {
      if (!content || abcPositionalAnnotationPattern.test(content))
        return whole;
      const parts = content.split("\\n");
      let changed = false;
      const nextParts = parts.map((part) => {
        const notation = detectChordNotation(part);
        if (!notation || notation === "english") return part;
        detectedNonEnglish ??= notation;
        changed = true;
        return transposeChord(part.trim(), 0, {
          notation,
          outputNotation: "english",
        });
      });
      return changed ? `"${nextParts.join("\\n")}"` : whole;
    });
  });

  return {
    abc: rewritten.join("\n"),
    chordOutputNotation: displayNotation ?? detectedNonEnglish,
  };
}

export function formatAbcChordName(
  chordName: string,
  outputNotation: Notation,
): string {
  return chordName
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || !parseChord(trimmed, { notation: "english" }))
        return line;
      return transposeChord(trimmed, 0, {
        notation: "english",
        outputNotation,
      });
    })
    .join("\n");
}

interface AbcTuneChord {
  name?: string;
  position?: string;
}

interface AbcTuneLike {
  lines?: Array<{
    staff?: Array<{
      voices?: Array<
        Array<{
          chord?: AbcTuneChord[];
        }>
      >;
    }>;
  }>;
}

export function rewriteAbcTuneChords(
  tune: unknown,
  outputNotation: Notation | undefined,
): void {
  if (!outputNotation || !tune || typeof tune !== "object") return;
  const parsed = tune as AbcTuneLike;
  for (const line of parsed.lines ?? []) {
    for (const staff of line.staff ?? []) {
      for (const voice of staff.voices ?? []) {
        for (const element of voice) {
          for (const chord of element.chord ?? []) {
            if (
              typeof chord.name !== "string" ||
              (chord.position && chord.position !== "default")
            ) {
              continue;
            }
            chord.name = formatAbcChordName(chord.name, outputNotation);
          }
        }
      }
    }
  }
}
