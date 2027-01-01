import { sha256 } from "@musicociel/publication/client";
import {
  arrangementTargetPath,
  inspectLibraryFile,
  isIndexableLibraryPath,
} from "../../core/index.js";
import {
  extractGlobalSearchSong,
  makeGlobalSearchSetlist,
  type GlobalSearchSetlist,
  type GlobalSearchSong,
} from "./global-search.js";

export type SearchIndexFileKind = "song" | "setlist" | "arrangement" | "other";

export const SEARCH_INDEX_FORMAT_VERSION = 1;

export interface SearchIndexFileState {
  path: string;
  fingerprint: string;
  formatVersion: number;
  kind: SearchIndexFileKind;
  leadsheet?: string;
  songPath?: string;
}

export interface SearchIndexLibraryData {
  songs: GlobalSearchSong[];
  setlists: GlobalSearchSetlist[];
  files: SearchIndexFileState[];
  complete: boolean;
  syncedHead?: string;
}

export interface SearchIndexProgress {
  done: number;
  total: number;
}

export interface SearchIndexInputFile {
  path: string;
  fingerprint: string;
  contentHash?: string;
  commit?: string;
}

export function emptySearchIndexLibrary(): SearchIndexLibraryData {
  return { songs: [], setlists: [], files: [], complete: false };
}

export function searchIndexHasCurrentFormat(
  data: SearchIndexLibraryData,
): boolean {
  return data.files.every(
    (file) => file.formatVersion === SEARCH_INDEX_FORMAT_VERSION,
  );
}

const READ_BATCH_SIZE = 100;
const PROCESSING_TIME_SLICE_MS = 8;

function now(): number {
  return globalThis.performance?.now() ?? Date.now();
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function readIndividually(
  paths: readonly string[],
  read: (path: string) => Promise<Uint8Array>,
): Promise<Map<string, Uint8Array>> {
  const result = new Map<string, Uint8Array>();
  let next = 0;
  async function worker(): Promise<void> {
    while (next < paths.length) {
      const path = paths[next]!;
      next += 1;
      try {
        result.set(path, await read(path));
      } catch {
        // Missing entries are handled by the caller.
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(6, paths.length) }, () => worker()),
  );
  return result;
}

function sameMembers<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  );
}

export async function updateSearchIndexFiles(options: {
  library: string;
  commit: string;
  files: readonly SearchIndexInputFile[];
  existing: SearchIndexLibraryData;
  read?: (path: string) => Promise<Uint8Array>;
  readMany?: (paths: readonly string[]) => Promise<Map<string, Uint8Array>>;
  onProgress?: (progress: SearchIndexProgress) => void;
}): Promise<{ data: SearchIndexLibraryData; changed: boolean }> {
  const existing = options.existing;
  const previousFiles = new Map(
    existing.files.map((file) => [file.path, file] as const),
  );
  const previousSongs = new Map(
    existing.songs.map((song) => [song.path, song] as const),
  );
  const previousSetlists = new Map(
    existing.setlists.map((setlist) => [setlist.path, setlist] as const),
  );
  const states = new Map<string, SearchIndexFileState>();
  const songs = new Map<string, GlobalSearchSong>();
  const setlists = new Map<string, GlobalSearchSetlist>();
  const inputs: SearchIndexInputFile[] = [];
  const seen = new Set<string>();
  const toRead: Array<{
    file: SearchIndexInputFile;
    previous?: SearchIndexFileState;
  }> = [];

  function reusePrevious(path: string, previous: SearchIndexFileState): void {
    states.set(path, previous);
    if (previous.kind === "song") {
      const song = previousSongs.get(path);
      if (song) songs.set(path, song);
    } else if (previous.kind === "setlist") {
      const setlist = previousSetlists.get(path);
      if (setlist) setlists.set(path, setlist);
    }
  }

  for (const file of options.files) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    inputs.push(file);
    const previous = previousFiles.get(file.path);
    const previousSong = previousSongs.get(file.path);
    const previousSetlist = previousSetlists.get(file.path);
    if (
      previous?.fingerprint === file.fingerprint &&
      previous.formatVersion === SEARCH_INDEX_FORMAT_VERSION &&
      ((previous.kind === "song" && previousSong) ||
        (previous.kind === "setlist" && previousSetlist) ||
        previous.kind === "arrangement" ||
        previous.kind === "other")
    ) {
      reusePrevious(file.path, previous);
    } else if (!isIndexableLibraryPath(file.path)) {
      states.set(file.path, {
        path: file.path,
        fingerprint: file.fingerprint,
        formatVersion: SEARCH_INDEX_FORMAT_VERSION,
        kind: "other",
      });
    } else {
      toRead.push({ file, ...(previous ? { previous } : {}) });
    }
  }

  const readMany =
    options.readMany ??
    (options.read
      ? (paths: readonly string[]) => readIndividually(paths, options.read!)
      : undefined);
  if (!readMany) throw new Error("A search index file reader is required");

  let complete = true;
  const decoder = new TextDecoder();
  let sliceStart = now();
  let processed = 0;
  if (toRead.length) options.onProgress?.({ done: 0, total: toRead.length });
  for (let start = 0; start < toRead.length; start += READ_BATCH_SIZE) {
    const batch = toRead.slice(start, start + READ_BATCH_SIZE);
    let contents = new Map<string, Uint8Array>();
    try {
      contents = await readMany(batch.map(({ file }) => file.path));
    } catch {
      contents = new Map();
    }
    for (const item of batch) {
      const bytes = contents.get(item.file.path);
      if (!bytes) {
        complete = false;
        if (item.previous) reusePrevious(item.file.path, item.previous);
        continue;
      }
      try {
        const text = decoder.decode(bytes);
        const inspected = inspectLibraryFile(item.file.path, text);
        const fingerprint = item.file.fingerprint;
        if (inspected.type === "song") {
          const contentHash = item.file.contentHash ?? sha256(bytes);
          const song = extractGlobalSearchSong(
            options.library,
            item.file.path,
            item.file.commit ?? options.commit,
            contentHash,
            text,
          );
          songs.set(item.file.path, song);
          states.set(item.file.path, {
            path: item.file.path,
            fingerprint,
            formatVersion: SEARCH_INDEX_FORMAT_VERSION,
            kind: "song",
          });
        } else if (inspected.type === "setlist") {
          setlists.set(
            item.file.path,
            makeGlobalSearchSetlist(
              options.library,
              item.file.path,
              inspected.title,
            ),
          );
          states.set(item.file.path, {
            path: item.file.path,
            fingerprint,
            formatVersion: SEARCH_INDEX_FORMAT_VERSION,
            kind: "setlist",
          });
        } else if (inspected.type === "arrangement") {
          states.set(item.file.path, {
            path: item.file.path,
            fingerprint,
            formatVersion: SEARCH_INDEX_FORMAT_VERSION,
            kind: "arrangement",
            ...(inspected.arrangement.leadsheet
              ? { leadsheet: inspected.arrangement.leadsheet }
              : {}),
          });
        } else {
          states.set(item.file.path, {
            path: item.file.path,
            fingerprint,
            formatVersion: SEARCH_INDEX_FORMAT_VERSION,
            kind: "other",
          });
        }
      } catch {
        complete = false;
        if (item.previous) reusePrevious(item.file.path, item.previous);
      }
      processed += 1;
      options.onProgress?.({ done: processed, total: toRead.length });
      if (now() - sliceStart >= PROCESSING_TIME_SLICE_MS) {
        await yieldToEventLoop();
        sliceStart = now();
      }
    }
  }

  const songPaths = [...songs.keys()];
  for (const [path, state] of states) {
    if (state.kind !== "arrangement") continue;
    const songPath = arrangementTargetPath(
      path,
      { leadsheet: state.leadsheet },
      songPaths,
    );
    if (state.songPath !== songPath) {
      states.set(path, {
        path: state.path,
        fingerprint: state.fingerprint,
        formatVersion: state.formatVersion,
        kind: "arrangement",
        ...(state.leadsheet ? { leadsheet: state.leadsheet } : {}),
        ...(songPath ? { songPath } : {}),
      });
    }
  }

  const nextFiles: SearchIndexFileState[] = [];
  const nextSongs: GlobalSearchSong[] = [];
  const nextSetlists: GlobalSearchSetlist[] = [];
  for (const file of inputs) {
    const state = states.get(file.path);
    if (!state) continue;
    nextFiles.push(state);
    const song = songs.get(file.path);
    if (song) nextSongs.push(song);
    const setlist = setlists.get(file.path);
    if (setlist) nextSetlists.push(setlist);
  }

  const unchanged =
    sameMembers(nextFiles, existing.files) &&
    sameMembers(nextSongs, existing.songs) &&
    sameMembers(nextSetlists, existing.setlists) &&
    complete === existing.complete;
  if (unchanged) return { data: existing, changed: false };
  return {
    data: {
      songs: nextSongs,
      setlists: nextSetlists,
      files: nextFiles,
      complete,
      ...(existing.syncedHead ? { syncedHead: existing.syncedHead } : {}),
    },
    changed: true,
  };
}
