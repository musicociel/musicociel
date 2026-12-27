import {
  browserFetch,
  cachedLibraries,
  loadLibraries,
  type LibraryHead,
} from "#lib/api";
import { connectivityState } from "#lib/connectivity.svelte";
import {
  extractGlobalSearchSong,
  type GlobalSearchSong,
} from "#lib/global-search";
import { readLibraryCache, syncLibraryPublication } from "#lib/library";
import { IndexedDbPublicationStore } from "#lib/storage";

interface IndexedLibrary {
  syncedHead?: string;
  songs: GlobalSearchSong[];
  complete: boolean;
}

let libraries: Record<string, IndexedLibrary> = {};
let songs = $state.raw<GlobalSearchSong[]>([]);
let ready = $state(false);
let loading = $state(false);
let cacheUnavailable = $state(false);
let refreshing: Promise<void> | undefined;
let refreshAgain = false;

export const globalSearchIndex = {
  get songs() {
    return songs;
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
  const store = new IndexedDbPublicationStore(library.name);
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
    return {
      ...(synced ? { syncedHead: library.head } : {}),
      songs: extracted.flat(),
      complete,
    };
  } catch {
    return { songs: previous?.songs ?? [], complete: false };
  } finally {
    await store.close().catch(() => {});
  }
}

async function indexLibraries(
  heads: LibraryHead[],
  sync: boolean,
  headsAreCurrent = false,
) {
  const indexed = await Promise.all(
    heads.map(
      async (library) =>
        [
          library.name,
          await indexLibrary(library, sync, headsAreCurrent),
        ] as const,
    ),
  );
  const changed =
    indexed.length !== Object.keys(libraries).length ||
    indexed.some(
      ([name, library]) =>
        !Object.hasOwn(libraries, name) || libraries[name] !== library,
    );
  libraries = Object.fromEntries(indexed);
  if (changed) songs = indexed.flatMap(([, library]) => library.songs);
  if (sync) cacheUnavailable = indexed.some(([, library]) => !library.complete);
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
    if (result.error && !result.libraries.length) {
      ready = true;
      cacheUnavailable = true;
      return;
    }
    await indexLibraries(result.libraries, true, result.reachable);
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
