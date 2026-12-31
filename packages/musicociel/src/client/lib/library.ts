import { metadata } from "@musicociel/chordpro";
import { parseSetlist } from "@musicociel/format";
import {
  syncPublication,
  type PublicationStore,
  type PublicationSyncProgress,
} from "@musicociel/publication/client";
import type { RepositoryBackend } from "@musicociel/repository";
import { parseSong, scanLibrary } from "../../core/index.js";
import type { SongSummary } from "../../core/index.js";
import { libraryBaseUrl, loadUiConfig } from "./api.js";

export interface SetlistSummary {
  path: string;
  title: string;
}

export interface CachedLibrary {
  songs: Array<SongSummary & { metadataTitle?: string }>;
  setlists: SetlistSummary[];
}

export function cachedLibraryFor(
  contents: ReadonlyMap<string, CachedLibrary>,
  name: string,
): CachedLibrary {
  return contents.get(name) ?? { songs: [], setlists: [] };
}

export async function syncLibraryPublication(
  library: { name: string; head?: string },
  store: PublicationStore,
  origin: string,
  fetcher: typeof fetch,
  options?: {
    pageUrl?: string;
    onProgress?: (progress: PublicationSyncProgress) => void;
  },
): Promise<void> {
  await loadUiConfig(fetcher);
  const baseUrl = new URL(
    libraryBaseUrl(library.name, options?.pageUrl),
    origin,
  ).toString();
  await syncPublication({
    fetch: fetcher,
    baseUrl,
    store,
    ...(options?.onProgress ? { onProgress: options.onProgress } : {}),
  });
  if (library.head) await store.putMeta("head", library.head);
}

async function scanFiles(
  paths: readonly string[],
  readFileText: (path: string) => Promise<string>,
): Promise<CachedLibrary> {
  const contents = new Map<string, string>();
  const read = async (path: string) => {
    const text = await readFileText(path);
    contents.set(path, text);
    return text;
  };
  const scan = await scanLibrary({
    files: paths.map((path) => ({ path })),
    read,
  });
  const songs = scan.songs.map((song) => {
    const text = contents.get(song.path);
    if (text === undefined) return song;
    try {
      const title = metadata(parseSong(song.path, text)).title?.trim();
      return title ? { ...song, metadataTitle: title } : song;
    } catch {
      return song;
    }
  });
  const setlists = scan.setlists.flatMap((path) => {
    try {
      const text = contents.get(path);
      if (!text) return [];
      return [{ path, title: parseSetlist(text).title }];
    } catch {
      return [];
    }
  });
  return { songs, setlists };
}

export async function readLibraryCache(
  store: PublicationStore,
): Promise<CachedLibrary> {
  const paths = await store.list();
  return await scanFiles(paths, async (path) => {
    const file = await store.get(path);
    if (!file) throw new Error(`Cached file not found: ${path}`);
    return new TextDecoder().decode(file.bytes);
  });
}

export async function scanRepository(
  backend: RepositoryBackend,
): Promise<CachedLibrary> {
  const entries = await backend.list();
  return await scanFiles(
    entries.map((entry) => entry.path),
    (path) => backend.readText(path),
  );
}
