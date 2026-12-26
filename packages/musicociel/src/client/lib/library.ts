import { metadata } from "@musicociel/chordpro";
import { parseSetlist } from "@musicociel/format";
import {
  syncPublication,
  type PublicationStore,
} from "@musicociel/publication/client";
import { parseSong, scanLibrary } from "../../core/index.js";
import type { SongSummary } from "../../core/index.js";
import { isStaticMode } from "./api.js";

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
  options?: { staticMode?: boolean; pageUrl?: string },
): Promise<void> {
  const staticMode = options?.staticMode ?? (await isStaticMode(fetcher));
  const pageUrl =
    options?.pageUrl ??
    (typeof window !== "undefined" ? window.location.href : origin);
  const baseUrl = staticMode
    ? new URL(
        `publications/${encodeURIComponent(library.name)}/`,
        pageUrl,
      ).toString()
    : new URL(
        `/api/libraries/${encodeURIComponent(library.name)}/`,
        origin,
      ).toString();
  await syncPublication({
    fetch: fetcher,
    baseUrl,
    store,
  });
  if (library.head) await store.putMeta("head", library.head);
}

export async function readLibraryCache(
  store: PublicationStore,
): Promise<CachedLibrary> {
  const paths = await store.list();
  const contents = new Map<string, string>();
  const read = async (path: string) => {
    const file = await store.get(path);
    if (!file) throw new Error(`Cached file not found: ${path}`);
    const text = new TextDecoder().decode(file.bytes);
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
