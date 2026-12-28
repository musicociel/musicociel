import {
  metadata,
  type ChordProLine,
  type ChordProSong,
} from "@musicociel/chordpro";
import { transposeChord } from "@musicociel/chords";
import {
  newEntryId,
  parseArrangement,
  removeAnnotation,
  upsertAnnotation,
  type Annotation,
  type AnnotationType,
} from "@musicociel/format";
import {
  createAnchor,
  inlineNotesKey,
  mergeById,
  placeAnnotation,
  songLines,
  type SongLine,
} from "../../core/annotations.js";
import {
  groupDestinations,
  loadNotes,
  newNotesFile,
  notesPath,
  updateNotesFile,
  type NotesDestination,
  type NotesFile,
  type NotesFileRef,
  type NotesLayer,
  type NotesTarget,
} from "./annotation-store.js";
import * as m from "./paraglide/messages.js";
import {
  noteLines,
  timestamp,
  type SongTextNotes,
} from "./song-notes-layout.js";

export interface NoteItem {
  annotation: Annotation;
  file: NotesFileRef;
  line?: SongLine;
  start: number;
  end: number;
}

export interface NoteDraft {
  item?: NoteItem;
  line: SongLine;
  /** Semitones between the written and the displayed chords. */
  transposition: number;
}

export interface NoteValues {
  type: AnnotationType;
  text: string;
  chord: string;
  replaces: string;
  /** Character range of the line, or the whole line. */
  range?: { start: number; end: number };
  library: string;
}

const HIDDEN_KEY = "musicociel-hidden-notes";

function storedHidden(): string[] {
  try {
    return JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
  } catch {
    return [];
  }
}

export function transposeNoteChord(chord: string, semitones: number): string {
  return chord && semitones % 12 ? transposeChord(chord, semitones) : chord;
}

/** Notes follow the library file of a song, or the entry holding an inline one. */
export function entryNotesTarget(
  reference: { library: string; path: string } | undefined,
  entryId: string | undefined,
  song: ChordProSong | undefined,
): NotesTarget | undefined {
  if (!song) return undefined;
  return reference
    ? { library: reference.library, path: reference.path }
    : { key: inlineNotesKey(song, entryId) };
}

export class SongNotes {
  private files = $state.raw<NotesFile[]>([]);
  private loadedPath = "";
  private replacing = $state.raw<NoteItem>();
  private transposition = 0;
  hidden = $state.raw<string[]>(storedHidden());
  annotating = $state(false);
  draft = $state.raw<NoteDraft>();
  destinations = $state.raw<NotesDestination[]>([]);
  error = $state("");

  constructor(
    readonly target: () => NotesTarget | undefined,
    private readonly song: () => ChordProSong | undefined,
  ) {}

  readonly items: NoteItem[] = $derived.by(() => {
    const song = this.song();
    if (!song) return [];
    const key = metadata(song).key;
    const all = this.files.flatMap((file) => {
      let annotations: Annotation[];
      try {
        annotations = parseArrangement(file.text).annotations ?? [];
      } catch {
        return [];
      }
      return annotations.map((annotation) => ({ annotation, file }));
    });
    return mergeById(all).map(({ annotation, file }) => {
      const placed = placeAnnotation(song, annotation, key);
      return {
        annotation: placed.annotation,
        file,
        ...(placed.match ? { line: placed.match.line } : {}),
        start: placed.match?.start ?? 0,
        end: placed.match?.end ?? 0,
      };
    });
  });

  isShown(value: NotesLayer | AnnotationType): boolean {
    return !this.hidden.includes(value);
  }

  toggle(value: NotesLayer | AnnotationType) {
    this.hidden = this.isShown(value)
      ? [...this.hidden, value]
      : this.hidden.filter((hidden) => hidden !== value);
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(this.hidden));
  }

  readonly songText: SongTextNotes = $derived.by(() => ({
    lines: noteLines(
      this.items.filter(
        ({ file, annotation }) =>
          this.isShown(file.layer) && this.isShown(annotation.type),
      ),
    ),
    annotating: this.annotating,
    onAnnotate: (source, transposition) =>
      void this.annotate(source, transposition),
    onOpen: (id, transposition) => this.edit(id, transposition),
  }));

  async load() {
    const target = this.target();
    const path = target ? notesPath(target) : "";
    if (path !== this.loadedPath) {
      this.loadedPath = path;
      this.files = [];
      this.cancel();
    }
    if (!target) return;
    const files = await loadNotes(target);
    if (path === this.loadedPath) this.files = files;
  }

  startAnnotating(item?: NoteItem) {
    this.replacing = item;
    this.annotating = true;
    this.error = "";
  }

  cancel() {
    this.annotating = false;
    this.replacing = undefined;
    this.draft = undefined;
    this.error = "";
  }

  private async annotate(source: ChordProLine, transposition: number) {
    const song = this.song();
    if (!song) return;
    const line = songLines(song).find((item) => item.source === source);
    if (!line) return;
    this.transposition = transposition;
    this.annotating = false;
    if (this.replacing) {
      const { annotation, file } = this.replacing;
      this.replacing = undefined;
      await this.write(file, (text) =>
        upsertAnnotation(text, {
          ...annotation,
          ...this.baseKey(annotation.type),
          updated: timestamp(),
          anchor: createAnchor(this.song()!, line),
        }),
      );
      return;
    }
    this.draft = { line, transposition };
    this.destinations = await groupDestinations();
  }

  edit(id: string, transposition = this.transposition) {
    const item = this.items.find((value) => value.annotation.id === id);
    const song = this.song();
    const line = item?.line ?? (song && songLines(song)[0]);
    if (item && line) this.draft = { item, line, transposition };
  }

  private baseKey(type: AnnotationType) {
    const song = this.song();
    const key = type === "chord" && song ? metadata(song).key : undefined;
    return key ? { baseKey: key } : {};
  }

  async save(values: NoteValues) {
    const draft = this.draft;
    const target = this.target();
    if (!draft || !target) return;
    const { item, line } = draft;
    const written = (chord: string) =>
      transposeNoteChord(chord.trim(), -draft.transposition);
    const now = timestamp();
    const annotation: Annotation = {
      id: item?.annotation.id ?? `${newEntryId()}${newEntryId()}`,
      type: values.type,
      ...(values.type === "chord"
        ? {
            chord: written(values.chord),
            ...(values.replaces ? { replaces: values.replaces } : {}),
            ...this.baseKey("chord"),
          }
        : values.text.trim()
          ? { text: values.text.trim() }
          : {}),
      created: item?.annotation.created ?? now,
      updated: now,
      anchor:
        item && !item.line
          ? item.annotation.anchor
          : createAnchor(
              this.song()!,
              line,
              values.range?.start,
              values.range?.end,
            ),
    };
    const file =
      item?.file ?? (await newNotesFile(target, values.library || undefined));
    if (await this.write(file, (text) => upsertAnnotation(text, annotation)))
      this.draft = undefined;
  }

  async remove(item: NoteItem) {
    const id = item.annotation.id;
    // The same note can be in several copies of the layer.
    const files = this.files.filter(
      (file) => file.writable && file.text.includes(id),
    );
    for (const file of files)
      if (!(await this.write(file, (text) => removeAnnotation(text, id))))
        return;
    this.draft = undefined;
  }

  private async write(file: NotesFileRef, change: (text: string) => string) {
    const target = this.target();
    if (!target) return false;
    this.error = "";
    try {
      await updateNotesFile(target, file, change);
      await this.load();
      return true;
    } catch {
      this.error = m.noteSaveError();
      return false;
    }
  }
}
