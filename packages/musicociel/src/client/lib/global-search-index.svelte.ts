import {
  browserFetch,
  cachedLibraries,
  loadLibraries,
  loadUiConfig,
  type LibraryHead,
} from "#lib/api";
import { connectivityState } from "#lib/connectivity.svelte";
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
import { isLibraryEnabled } from "#lib/library-availability.svelte";
import { BrowserPublicationStore } from "#lib/storage";

interface IndexedLibrary {
  syncedHead?: string;
  songs: GlobalSearchSong[];
  setlists: GlobalSearchSetlist[];
  complete: boolean;
}

let libraries: Record<string, IndexedLibrary> = {};
let indexedSongs = $state.raw<GlobalSearchSong[]>([]);
let indexedSetlists = $state.raw<GlobalSearchSetlist[]>([]);
const songs = $derived(
  indexedSongs.filter((song) => isLibraryEnabled(song.library)),
);
const setlists = $derived(
  indexedSetlists.filter((setlist) => isLibraryEnabled(setlist.library)),
);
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
    return {
      ...(synced ? { syncedHead: library.head } : {}),
      songs: extracted.flat(),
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
    return {
      songs: extracted.flat(),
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
      heads
        .filter((library) => isLibraryEnabled(library.name))
        .map(
          async (library) =>
            [
              library.name,
              await indexLibrary(library, sync, headsAreCurrent),
            ] as const,
        ),
    ),
    Promise.all(
      localDescriptors
        .filter((descriptor) => isLibraryEnabled(descriptor.id))
        .map(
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
    indexedSongs = indexed.flatMap(([, library]) => library.songs);
    indexedSetlists = indexed.flatMap(([, library]) => library.setlists);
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
