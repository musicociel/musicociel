import { extractAbcLeadsheet } from "@musicociel/abc";
import { abcTuneStartOffsets } from "./abc-tunes.js";

// Keep this structural: packaged declarations cannot reference workspace packages.
export type AbcScoreAnchor =
  | {
      kind: "music";
      tuneIndex: number;
      startChar: number;
      endChar: number;
      firstEventIndex: number;
      lastEventIndex: number;
      lyricIndex?: number;
    }
  | {
      kind: "endWords";
      tuneIndex: number;
      endWordIndex: number;
      startChar: number;
      endChar: number;
    };

export interface AbcScoreSlideRange {
  section: number;
  lineStart: number;
  lineEnd: number;
}

export interface AbcScoreSlideAnchor {
  section: number;
  lineIndex: number;
  anchor: AbcScoreAnchor;
}

export interface AbcScoreMusicPosition {
  tuneIndex: number;
  startChar: number;
  endChar: number;
  voiceIndex?: number;
}

export interface AbcScoreSystemRangeLike {
  start: number;
  end: number;
  tuneIndex?: number;
  endWordStart?: number;
  endWordEnd?: number;
  parts?: Array<{ start: number; end: number }>;
}

function anchorRelativeToTune(
  anchor: AbcScoreAnchor,
  tuneOffsets: readonly number[],
): AbcScoreAnchor {
  const offset = tuneOffsets[anchor.tuneIndex] ?? 0;
  if (!offset) return anchor;
  return {
    ...anchor,
    startChar: anchor.startChar - offset,
    endChar: anchor.endChar - offset,
  };
}

/** Maps extracted ABC leadsheet lines to the slides that contain them. Positions are relative to each tune, matching abcjs after line wrapping. */
export function abcScoreSlideAnchors(
  abcSource: string,
  slideRanges: readonly AbcScoreSlideRange[],
): AbcScoreSlideAnchor[] {
  if (!slideRanges.length) return [];
  const lines = extractAbcLeadsheet(abcSource, { includeAnchors: true });
  const tuneOffsets = abcTuneStartOffsets(abcSource);
  const output: AbcScoreSlideAnchor[] = [];
  for (const range of slideRanges) {
    if (
      !Number.isInteger(range.section) ||
      !Number.isInteger(range.lineStart) ||
      !Number.isInteger(range.lineEnd) ||
      range.lineStart < 0 ||
      range.lineEnd < range.lineStart
    )
      continue;
    for (
      let lineIndex = range.lineStart;
      lineIndex <= range.lineEnd;
      lineIndex += 1
    ) {
      const anchor = lines[lineIndex]?.anchor;
      if (anchor)
        output.push({
          section: range.section,
          lineIndex,
          anchor: anchorRelativeToTune(anchor, tuneOffsets),
        });
    }
  }
  return output;
}

export function abcScoreAnchorOverlapsPosition(
  anchor: AbcScoreAnchor,
  position: AbcScoreMusicPosition,
): boolean {
  return (
    anchor.kind === "music" &&
    anchor.tuneIndex === position.tuneIndex &&
    position.startChar < anchor.endChar &&
    position.endChar > anchor.startChar
  );
}

/** Returns unique slide candidates for a music element, optionally restricted to one aligned lyric verse. */
export function abcScoreSectionsAtPosition(
  anchors: readonly AbcScoreSlideAnchor[],
  position: AbcScoreMusicPosition,
  lyricIndex?: number | null,
): number[] {
  const sections = new Set<number>();
  for (const item of anchors) {
    if (!abcScoreAnchorOverlapsPosition(item.anchor, position)) continue;
    if (item.anchor.kind === "music") {
      if (lyricIndex === null && item.anchor.lyricIndex !== undefined) continue;
      if (
        typeof lyricIndex === "number" &&
        item.anchor.lyricIndex !== lyricIndex
      )
        continue;
    }
    sections.add(item.section);
  }
  return [...sections].sort((left, right) => left - right);
}

export function abcScoreSystemOverlapsMusicPosition(
  system: AbcScoreSystemRangeLike,
  position: AbcScoreMusicPosition,
): boolean {
  if (system.tuneIndex !== undefined && system.tuneIndex !== position.tuneIndex)
    return false;
  const parts = system.parts?.length
    ? system.parts
    : [{ start: system.start, end: system.end }];
  return parts.some(
    (part) => part.start < position.endChar && part.end > position.startChar,
  );
}

export function abcScoreAnchorOverlapsSystem(
  anchor: AbcScoreAnchor,
  system: AbcScoreSystemRangeLike,
): boolean {
  if (anchor.kind === "endWords")
    return (
      system.endWordStart !== undefined &&
      system.endWordEnd !== undefined &&
      anchor.endWordIndex >= system.endWordStart &&
      anchor.endWordIndex < system.endWordEnd
    );
  return abcScoreSystemOverlapsMusicPosition(system, {
    tuneIndex: anchor.tuneIndex,
    startChar: anchor.startChar,
    endChar: anchor.endChar,
  });
}

/** Returns unique slide candidates for one unaligned end-words line. */
export function abcScoreSectionsForEndWords(
  anchors: readonly AbcScoreSlideAnchor[],
  tuneIndex: number,
  endWordIndex: number,
): number[] {
  const sections = new Set<number>();
  for (const item of anchors) {
    if (
      item.anchor.kind === "endWords" &&
      item.anchor.tuneIndex === tuneIndex &&
      item.anchor.endWordIndex === endWordIndex
    )
      sections.add(item.section);
  }
  return [...sections].sort((left, right) => left - right);
}

/** Computes the score pages containing each slide from per-system page numbers. */
export function abcScoreSectionPageMapping(
  anchors: readonly AbcScoreSlideAnchor[],
  systems: readonly AbcScoreSystemRangeLike[],
  systemPages: readonly number[],
): { firstPages: number[]; pages: number[][] } {
  const pageSets = new Map<number, Set<number>>();
  for (const item of anchors) {
    for (const [systemIndex, system] of systems.entries()) {
      const page = systemPages[systemIndex];
      if (
        page === undefined ||
        !abcScoreAnchorOverlapsSystem(item.anchor, system)
      )
        continue;
      const set = pageSets.get(item.section) ?? new Set<number>();
      set.add(page);
      pageSets.set(item.section, set);
    }
  }
  const firstPages: number[] = [];
  const pages: number[][] = [];
  for (const [section, set] of pageSets) {
    const sectionPages = [...set].sort((left, right) => left - right);
    pages[section] = sectionPages;
    const firstPage = sectionPages[0];
    if (firstPage !== undefined) firstPages[section] = firstPage;
  }
  return { firstPages, pages };
}
