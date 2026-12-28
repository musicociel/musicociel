import type { ChordProLine } from "@musicociel/chordpro";
import type { Annotation } from "@musicociel/format";
import type { NotesLayer } from "./annotation-store.js";
import type { ChordLineItem } from "./song-layout.js";

export type LineNote = Annotation & {
  layer: NotesLayer;
  start: number;
  end: number;
};

export interface SongTextNotes {
  lines: Map<ChordProLine, LineNote[]>;
  annotating: boolean;
  onAnnotate: (line: ChordProLine, transposition: number) => void;
  onOpen: (id: string, transposition: number) => void;
}

export const timestamp = () => new Date().toISOString();

export function noteLines(
  items: readonly {
    annotation: Annotation;
    file: { layer: NotesLayer };
    line?: { source: ChordProLine };
    start: number;
    end: number;
  }[],
): SongTextNotes["lines"] {
  const lines: SongTextNotes["lines"] = new Map();
  for (const { annotation, line, file, start, end } of items) {
    if (!line) continue;
    const notes = lines.get(line.source) ?? [];
    notes.push({ ...annotation, layer: file.layer, start, end });
    lines.set(line.source, notes);
  }
  return lines;
}

type Word = Extract<ChordLineItem, { type: "word" }>;
export type NotedSegment = Word["segments"][number] & { noteId?: string };

/** Adds the chords of notes to a line and tells which words are highlighted. */
export function annotateWords(
  items: ChordLineItem[],
  notes: readonly LineNote[],
) {
  let offset = 0;
  const words = items.flatMap((item) => {
    const start = offset;
    offset += item.type === "word" ? item.lyrics.length : item.text.length;
    if (item.type !== "word") return [];
    const segments: NotedSegment[] = [...item.segments];
    return [{ item, segments, start, end: offset }];
  });
  for (const note of notes) {
    if (note.type !== "chord" || !note.chord) continue;
    const chord = { chord: note.chord, noteId: note.id };
    const after = words.filter((word) => word.end > note.start);
    const replaced = note.replaces
      ? after
          .flatMap((word) => word.segments.map((value) => ({ word, value })))
          .find(({ value }) => value.chord === note.replaces)
      : undefined;
    if (replaced) {
      const at = replaced.word.segments.indexOf(replaced.value);
      replaced.word.segments[at] = { ...replaced.value, ...chord };
      continue;
    }
    const segments = (after[0] ?? words.at(-1))?.segments;
    if (!segments) continue;
    if (segments[0] && !segments[0].chord)
      segments[0] = { ...segments[0], ...chord };
    else segments.unshift({ ...chord, lyrics: "" });
  }
  return items.map((item) => {
    const word = words.find((candidate) => candidate.item === item);
    if (!word) return item;
    const highlighted = notes.some(
      (note) =>
        note.type === "highlight" &&
        note.start < word.end &&
        note.end > word.start,
    );
    return {
      ...(item as Word),
      segments: word.segments,
      highlighted,
    };
  });
}
