import {
  browserFetch,
  cachedLibraries,
  loadLibraries,
  loadUiConfig,
  type LibraryHead,
} from "#lib/api";
import { connectivityState } from "#lib/connectivity.svelte";
import type { GlobalSearchSetlist, GlobalSearchSong } from "#lib/global-search";
import {
  emptySearchIndexLibrary,
  updateSearchIndexFiles,
  type SearchIndexInputFile,
  type SearchIndexLibraryData,
} from "#lib/global-search-indexer";
import { GlobalSearchIndexStore } from "#lib/global-search-store";
import { syncLibraryPublication } from "#lib/library";
import {
  localRepositories,
  type LocalLibraryDescriptor,
} from "#lib/local-repositories";
import { LOCAL_SONG_COMMIT } from "#lib/local-sessions";
import { isLibraryEnabled } from "#lib/library-availability.svelte";
import { BrowserPublicationStore } from "#lib/storage";
import { sha256 } from "@musicociel/publication/client";

type IndexedLibrary = SearchIndexLibraryData;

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

const persistentIndex = new GlobalSearchIndexStore();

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

async function existingIndex(
  library: string,
): Promise<IndexedLibrary | undefined> {
  if (Object.hasOwn(libraries, library)) return libraries[library];
  return await persistentIndex.load(library).catch(() => undefined);
}

async function saveIndex(
  library: string,
  previous: IndexedLibrary | undefined,
  next: IndexedLibrary,
): Promise<void> {
  await persistentIndex
    .save(library, previous ?? emptySearchIndexLibrary(), next)
    .catch(() => {});
}

async function indexLibrary(
  library: LibraryHead,
  sync: boolean,
  headIsCurrent: boolean,
): Promise<IndexedLibrary> {
  const previous = await existingIndex(library.name);
  if (!sync && previous?.complete) return previous;
  if (
    headIsCurrent &&
    previous?.complete &&
    previous.syncedHead === library.head
  )
    return previous;

  const store = new BrowserPublicationStore(library.name);
  try {
    let synced = false;
    if (sync) {
      try {
        await syncLibraryPublication(
          library,
          store,
          location.origin,
          browserFetch,
        );
        synced = true;
      } catch {
        if (previous) return previous;
      }
    }
    const metadata = await store.listMetadata();
    const files: SearchIndexInputFile[] = metadata.map((file) => ({
      path: file.path,
      fingerprint: `sha256:${file.sha256 || library.head}`,
      ...(file.sha256 ? { contentHash: file.sha256 } : {}),
      ...(file.version ? { commit: file.version } : {}),
    }));
    const updated = await updateSearchIndexFiles({
      library: library.name,
      commit: library.head,
      files,
      existing: previous ?? emptySearchIndexLibrary(),
      readMany: async (paths) => {
        const contents = await store.getMany(paths);
        return new Map(
          [...contents].map(([path, file]) => [path, file.bytes] as const),
        );
      },
    });
    const next: IndexedLibrary = { ...updated.data };
    if (synced) next.syncedHead = library.head;
    if (sync && !synced && !previous) next.complete = false;
    await saveIndex(library.name, previous, next);
    return next;
  } catch {
    return previous ?? emptySearchIndexLibrary();
  } finally {
    await store.close().catch(() => {});
  }
}

async function localInputFiles(
  descriptor: LocalLibraryDescriptor,
): Promise<SearchIndexInputFile[]> {
  const entries = await descriptor.backend.list();
  const result: Array<SearchIndexInputFile | undefined> = entries.map(
    (entry) =>
      entry.size !== undefined && entry.lastModified !== undefined
        ? {
            path: entry.path,
            fingerprint: `meta:${entry.size}:${entry.lastModified}`,
          }
        : undefined,
  );
  let next = 0;
  const unreadableFingerprint = `unreadable:${Date.now()}`;
  const missing = entries
    .map((entry, index) => ({ entry, index }))
    .filter((_, index) => result[index] === undefined);
  async function worker(): Promise<void> {
    while (next < missing.length) {
      const item = missing[next]!;
      next += 1;
      try {
        const bytes = await descriptor.backend.read(item.entry.path);
        const contentHash = sha256(bytes);
        result[item.index] = {
          path: item.entry.path,
          fingerprint: `sha256:${contentHash}`,
          contentHash,
        };
      } catch {
        result[item.index] = {
          path: item.entry.path,
          fingerprint: `${unreadableFingerprint}:${item.entry.path}`,
        };
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(6, missing.length) }, () => worker()),
  );
  return result.flatMap((file, index) =>
    file ? [file] : [{ path: entries[index]!.path, fingerprint: "unknown" }],
  );
}

async function indexLocalLibrary(
  descriptor: LocalLibraryDescriptor,
): Promise<IndexedLibrary> {
  if (descriptor.permissionNeeded)
    return { ...emptySearchIndexLibrary(), complete: true };
  const previous = await existingIndex(descriptor.id);
  try {
    const files = await localInputFiles(descriptor);
    const updated = await updateSearchIndexFiles({
      library: descriptor.id,
      commit: LOCAL_SONG_COMMIT,
      files,
      existing: previous ?? emptySearchIndexLibrary(),
      read: (path) => descriptor.backend.read(path),
    });
    await saveIndex(descriptor.id, previous, updated.data);
    return updated.data;
  } catch {
    return previous ?? emptySearchIndexLibrary();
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
    const librariesPromise = loadLibraries(browserFetch);
    if (!Object.keys(libraries).length)
      await indexLibraries(cachedLibraries().libraries, false);
    const result = await librariesPromise;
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
