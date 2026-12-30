import { extractAbcLeadsheet } from "@musicociel/abc";
import {
  balancedChunks,
  sectionRawContent,
  sections,
} from "@musicociel/chordpro";

export interface SlideSongSection {
  index: number;
  type: string;
  label?: string;
  continued?: boolean;
  startLine: number;
  endLine: number;
  abcLineStart?: number;
  abcLineEnd?: number;
}

interface AbcLeadsheetSlideLine {
  empty?: boolean;
  voice?: string;
}

interface AbcSlideRange {
  start: number;
  end: number;
  lineCount: number;
}

interface ChordProSongInput {
  source: string;
  lines: Array<{
    type: "directive" | "comment" | "empty" | "lyrics" | "raw";
    raw: string;
    ending: string;
    name?: string;
    args?: string;
    segments?: Array<{ chord?: string; lyrics: string }>;
  }>;
}

export function abcLeadsheetSlideRanges(
  lines: readonly AbcLeadsheetSlideLine[],
  maxLines?: number,
): AbcSlideRange[] {
  const groups: AbcSlideRange[] = [];
  let start = -1;
  let end = -1;
  let lineCount = 0;
  let voice: string | undefined;

  const flush = () => {
    if (lineCount > 0) groups.push({ start, end, lineCount });
    start = -1;
    end = -1;
    lineCount = 0;
    voice = undefined;
  };

  for (const [index, line] of lines.entries()) {
    if (line.empty) {
      flush();
      continue;
    }
    if (lineCount > 0 && line.voice !== voice) flush();
    if (lineCount === 0) {
      start = index;
      voice = line.voice;
    }
    end = index;
    lineCount += 1;
  }
  flush();

  const splitLines =
    maxLines !== undefined && Number.isFinite(maxLines) && maxLines > 0
      ? Math.floor(maxLines)
      : 0;
  if (!splitLines) return groups;

  return groups.flatMap((group) => {
    if (group.lineCount <= splitLines) return [group];
    const chunkSizes = balancedChunks(
      group.lineCount,
      Math.ceil(group.lineCount / splitLines),
    );
    const output: AbcSlideRange[] = [];
    let lineOffset = 0;
    for (const chunkSize of chunkSizes) {
      const chunkStart = group.start + lineOffset;
      const chunkEnd = chunkStart + chunkSize - 1;
      output.push({
        start: chunkStart,
        end: chunkEnd,
        lineCount: chunkSize,
      });
      lineOffset += chunkSize;
    }
    return output;
  });
}

export function songSlideSections(
  song: ChordProSongInput,
  options: { maxLines?: number } = {},
): SlideSongSection[] {
  const output: SlideSongSection[] = [];
  for (const section of sections(song, options)) {
    if (section.type !== "abc") {
      output.push({ ...section, index: output.length });
      continue;
    }
    const leadsheetLines = extractAbcLeadsheet(
      sectionRawContent(song, section),
    );
    const ranges = abcLeadsheetSlideRanges(leadsheetLines, options.maxLines);
    if (!ranges.length) {
      output.push({ ...section, index: output.length });
      continue;
    }
    const { label, continued, ...baseSection } = section;
    for (const [partIndex, range] of ranges.entries()) {
      output.push({
        ...baseSection,
        index: output.length,
        ...(partIndex === 0 && label ? { label } : {}),
        ...(partIndex > 0 || continued ? { continued: true } : {}),
        abcLineStart: range.start,
        abcLineEnd: range.end,
      });
    }
  }
  return output;
}
