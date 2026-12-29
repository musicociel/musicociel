import {
  browserFetch,
  cachedLibraries,
  loadLibraries,
  loadUiConfig,
  type LibraryHead,
} from "#lib/api";
import { connectivityState } from "#lib/connectivity.svelte";
import type { ArrangementScanEntry } from "../../core/index.js";
import { loadLibrarySong } from "#lib/arrangement";
import {
  extractGlobalSearchSong,
  type GlobalSearchSetlist,
  type GlobalSearchSong,
} from "#lib/global-search";
import {
  readLibraryCache,
  scanRepository,
  syncLibraryPublication,
} from "#lib/library";
import {
  localRepositories,
  type LocalLibraryDescriptor,
} from "#lib/local-repositories";
import { BrowserPublicationStore } from "#lib/storage";

interface IndexedLibrary {
  syncedHead?: string;
  songs: GlobalSearchSong[];
  setlists: GlobalSearchSetlist[];
  complete: boolean;
}

let libraries: Record<string, IndexedLibrary> = {};
let songs = $state.raw<GlobalSearchSong[]>([]);
let setlists = $state.raw<GlobalSearchSetlist[]>([]);
let ready = $state(false);
let loading = $state(false);
let cacheUnavailable = $state(false);
let refreshing: Promise<void> | undefined;
let refreshAgain = false;

export const globalSearchIndex = {
  get songs() {
    return songs;
  },
  get setlists() {
    return setlists;
  },
  get ready() {
    return ready;
  },
  get loading() {
    return loading;
  },
  get cacheUnavailable() {
    return cacheUnavailable;
  },
};

function songKey(path: string, commit: string) {
  return `${path}\n${commit}`;
}

interface ArrangementFileContent {
  text: string;
  bytes: Uint8Array;
  version?: string;
}

/**
 * Extracts search entries for titled arrangements: the entry identity is the
 * arrangement `.musicociel` path, while title/lyrics come from the resolved
 * song content. Arrangement entries are always re-extracted (not reused from
 * the parse cache) because their content depends on the whole chain.
 */
async function extractArrangementEntries(
  libraryId: string,
  entries: ArrangementScanEntry[],
  readFile: (path: string) => Promise<ArrangementFileContent | undefined>,
  listFiles: () => Promise<string[]>,
): Promise<GlobalSearchSong[]> {
  const out: GlobalSearchSong[] = [];
  for (const entry of entries) {
    try {
      const arrangementFile = await readFile(entry.path);
      if (!arrangementFile) continue;
      const loaded = await loadLibrarySong(libraryId, entry.path, {
        text: arrangementFile.text,
        readFile: async (lib, path) => {
          if (lib !== libraryId) throw new Error(`Cross-library: ${lib}`);
          const file = await readFile(path);
          if (!file) throw new Error(`File not found: ${path}`);
          return file.text;
        },
        listFiles,
      });
      const contentBytes = new TextEncoder().encode(loaded.text);
      const extracted = extractGlobalSearchSong(
        libraryId,
        loaded.contentPath,
        arrangementFile.version ?? "local",
        loaded.text,
        contentBytes,
      );
      out.push({
        ...extracted,
        path: entry.path,
        bytes: new Uint8Array(arrangementFile.bytes),
        title: entry.title,
        ...(entry.artist ? { artist: entry.artist } : {}),
        ...(entry.key ? { key: entry.key } : {}),
      });
    } catch {
      // Unresolvable arrangements stay out of search results.
    }
  }
  return out;
}

async function indexLibrary(
  library: LibraryHead,
  sync: boolean,
  headIsCurrent: boolean,
): Promise<IndexedLibrary> {
  const previous = Object.hasOwn(libraries, library.name)
    ? libraries[library.name]
    : undefined;
  if (
    headIsCurrent &&
    previous?.complete &&
    previous.syncedHead === library.head
  )
    return previous;
  const parsed = new Map(
    previous?.songs.map((song) => [songKey(song.path, song.commit), song]),
  );
  const store = new BrowserPublicationStore(library.name);
  try {
    const synced =
      sync &&
      (await syncLibraryPublication(
        library,
        store,
        location.origin,
        browserFetch,
      ).then(
        () => true,
        () => false,
      ));
    const cached = await readLibraryCache(store);
    let complete = true;
    const extracted = await Promise.all(
      cached.songs.map(async (item) => {
        const file = await store.get(item.path);
        if (!file?.version) {
          complete = false;
          return [];
        }
        const reused = parsed.get(songKey(item.path, file.version));
        if (reused) return [reused];
        try {
          return [
            extractGlobalSearchSong(
              library.name,
              item.path,
              file.version,
              new TextDecoder().decode(file.bytes),
              file.bytes,
            ),
          ];
        } catch {
          return [];
        }
      }),
    );
    const arrangementSongs = await extractArrangementEntries(
      library.name,
      cached.arrangements,
      async (path) => {
        const file = await store.get(path);
        if (!file) return undefined;
        return {
          text: new TextDecoder().decode(file.bytes),
          bytes: new Uint8Array(file.bytes),
          ...(file.version ? { version: file.version } : {}),
        };
      },
      async () => store.list(),
    );
    return {
      ...(synced ? { syncedHead: library.head } : {}),
      songs: [...extracted.flat(), ...arrangementSongs],
      setlists: cached.setlists.map((setlist) => ({
        library: library.name,
        ...setlist,
      })),
      complete,
    };
  } catch {
    return {
      songs: previous?.songs ?? [],
      setlists: previous?.setlists ?? [],
      complete: false,
    };
  } finally {
    await store.close().catch(() => {});
  }
}

async function indexLocalLibrary(
  descriptor: LocalLibraryDescriptor,
): Promise<IndexedLibrary> {
  if (descriptor.permissionNeeded)
    return { songs: [], setlists: [], complete: true };
  try {
    const scanned = await scanRepository(descriptor.backend);
    const extracted = await Promise.all(
      scanned.songs.map(async (item) => {
        try {
          const rawBytes = await descriptor.backend.read(item.path);
          const bytes = new Uint8Array(rawBytes.byteLength);
          bytes.set(rawBytes);
          return [
            extractGlobalSearchSong(
              descriptor.id,
              item.path,
              "local",
              new TextDecoder().decode(bytes),
              bytes,
            ),
          ];
        } catch {
          return [];
        }
      }),
    );
    const arrangementSongs = await extractArrangementEntries(
      descriptor.id,
      scanned.arrangements,
      async (path) => {
        try {
          const bytes = new Uint8Array(await descriptor.backend.read(path));
          return {
            text: new TextDecoder().decode(bytes),
            bytes,
          };
        } catch {
          return undefined;
        }
      },
      async () => (await descriptor.backend.list()).map((file) => file.path),
    );
    return {
      songs: [...extracted.flat(), ...arrangementSongs],
      setlists: scanned.setlists.map((setlist) => ({
        library: descriptor.id,
        ...setlist,
      })),
      complete: true,
    };
  } catch {
    return { songs: [], setlists: [], complete: false };
  }
}

async function indexLibraries(
  heads: LibraryHead[],
  sync: boolean,
  headsAreCurrent = false,
) {
  await localRepositories.init();
  const uiConfig = await loadUiConfig(browserFetch).catch(() => undefined);
  const localDescriptors = localRepositories.listDescriptors({
    browserLibraries: uiConfig?.features.browserLibraries ?? true,
    localFiles: uiConfig?.features.localFiles ?? true,
  });
  const [serverIndexed, localIndexed] = await Promise.all([
    Promise.all(
      heads.map(
        async (library) =>
          [
            library.name,
            await indexLibrary(library, sync, headsAreCurrent),
          ] as const,
      ),
    ),
    Promise.all(
      localDescriptors.map(
        async (descriptor) =>
          [descriptor.id, await indexLocalLibrary(descriptor)] as const,
      ),
    ),
  ]);
  const indexed = [...serverIndexed, ...localIndexed];
  const changed =
    indexed.length !== Object.keys(libraries).length ||
    indexed.some(
      ([name, library]) =>
        !Object.hasOwn(libraries, name) || libraries[name] !== library,
    );
  libraries = Object.fromEntries(indexed);
  if (changed) {
    songs = indexed.flatMap(([, library]) => library.songs);
    setlists = indexed.flatMap(([, library]) => library.setlists);
  }
  if (sync)
    cacheUnavailable = serverIndexed.some(([, library]) => !library.complete);
  ready = true;
}

async function refresh() {
  loading = true;
  try {
    if (!Object.keys(libraries).length) {
      const local = cachedLibraries().libraries;
      if (local.length) await indexLibraries(local, false);
    }
    const result = await loadLibraries(browserFetch);
    if (result.reachable) connectivityState.server = "online";
    await indexLibraries(result.libraries, true, result.reachable);
    if (result.error && !result.libraries.length) {
      cacheUnavailable = true;
    }
  } finally {
    loading = false;
  }
}

export function refreshGlobalSearchIndex(): Promise<void> {
  if (refreshing) {
    refreshAgain = true;
    return refreshing;
  }
  refreshing = (async () => {
    try {
      do {
        refreshAgain = false;
        await refresh();
      } while (refreshAgain);
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}
