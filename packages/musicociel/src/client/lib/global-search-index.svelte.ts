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
  searchIndexHasCurrentFormat,
  updateSearchIndexFiles,
  type SearchIndexFileState,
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
import { automaticLibrarySyncEnabled } from "#lib/library-sync.svelte";
import { BrowserPublicationStore } from "#lib/storage";
import { sha256 } from "@musicociel/publication/client";

type IndexedLibrary = SearchIndexLibraryData;

export type IndexedLibraryFile = SearchIndexFileState & { library: string };

export type LibraryPreparationPhase =
  | "waiting"
  | "syncing"
  | "indexing"
  | "ready"
  | "offline"
  | "error"
  | "disabled";

export interface LibraryPreparationStatus {
  phase: LibraryPreparationPhase;
  done?: number;
  total?: number;
  outdated?: boolean;
}

export interface LibraryPreparationSummary {
  active: boolean;
  indeterminate: boolean;
  done: number;
  total: number;
  current?: string;
}

let libraries: Record<string, IndexedLibrary> = {};
let indexedSongs = $state.raw<GlobalSearchSong[]>([]);
let indexedSetlists = $state.raw<GlobalSearchSetlist[]>([]);
let indexedFiles = $state.raw<IndexedLibraryFile[]>([]);
let libraryStatuses = $state.raw<Record<string, LibraryPreparationStatus>>({});
let libraryNames = $state.raw<Record<string, string>>({});
const songs = $derived(
  indexedSongs.filter((song) => isLibraryEnabled(song.library)),
);
const setlists = $derived(
  indexedSetlists.filter((setlist) => isLibraryEnabled(setlist.library)),
);
const preparation = $derived.by((): LibraryPreparationSummary => {
  let active = false;
  let indeterminate = false;
  let done = 0;
  let total = 0;
  let current: string | undefined;
  const entries = Object.entries(libraryStatuses);
  for (const [library, status] of entries) {
    if (
      status.phase !== "waiting" &&
      status.phase !== "syncing" &&
      status.phase !== "indexing"
    )
      continue;
    active = true;
    current ??= library;
    if (status.done !== undefined && status.total !== undefined) {
      done += Math.min(status.done, status.total);
      total += status.total;
    } else {
      indeterminate = true;
    }
  }
  return {
    active,
    indeterminate,
    done,
    total,
    ...(current ? { current } : {}),
  };
});
let ready = $state(false);
let loading = $state(false);
let cacheUnavailable = $state(false);
let refreshing: Promise<void> | undefined;
let refreshAgain = false;
let refreshSyncRequested = false;
let priorityLibraries: string[] = [];
let forcedLibraries: string[] = [];

const persistentIndex = new GlobalSearchIndexStore();

export const globalSearchIndex = {
  get songs() {
    return songs;
  },
  get allSongs() {
    return indexedSongs;
  },
  get setlists() {
    return setlists;
  },
  get allSetlists() {
    return indexedSetlists;
  },
  get files() {
    return indexedFiles;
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
  get libraryStatuses() {
    return libraryStatuses;
  },
  get libraryNames() {
    return libraryNames;
  },
  get preparation() {
    return preparation;
  },
};

export function updateGlobalSearchLibraryName(id: string, name: string): void {
  if (!Object.hasOwn(libraryNames, id) || libraryNames[id] === name) return;
  libraryNames = { ...libraryNames, [id]: name };
}

function setLibraryStatus(
  library: string,
  status: LibraryPreparationStatus,
): void {
  libraryStatuses = { ...libraryStatuses, [library]: status };
}

function removeMissingStatuses(currentIds: ReadonlySet<string>): void {
  const entries = Object.entries(libraryStatuses);
  if (entries.every(([library]) => currentIds.has(library))) return;
  libraryStatuses = Object.fromEntries(
    entries.filter(([library]) => currentIds.has(library)),
  );
}

async function existingIndex(
  library: string,
): Promise<IndexedLibrary | undefined> {
  if (Object.hasOwn(libraries, library)) return libraries[library];
  return await persistentIndex.load(library).catch(() => undefined);
}

async function cachedPublicationHead(
  library: string,
): Promise<string | undefined> {
  const store = new BrowserPublicationStore(library);
  try {
    return await store.getMeta("head").catch(() => undefined);
  } finally {
    await store.close().catch(() => {});
  }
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

function statusForFailure(
  headIsCurrent: boolean,
  fileCount: number,
  outdated = false,
): LibraryPreparationStatus {
  return withOutdated(
    {
      phase: headIsCurrent ? "error" : "offline",
      done: fileCount,
      total: fileCount,
    },
    outdated,
  );
}

function withOutdated(
  status: LibraryPreparationStatus,
  outdated: boolean,
): LibraryPreparationStatus {
  return outdated ? { ...status, outdated: true } : status;
}

function throttledProgressStatus(
  library: string,
  phase: "syncing" | "indexing",
  outdated = false,
): (progress: { done: number; total: number }) => void {
  let lastUpdate = 0;
  return (progress) => {
    const current = globalThis.performance?.now() ?? Date.now();
    if (
      progress.done !== 0 &&
      progress.done !== progress.total &&
      current - lastUpdate < 100
    )
      return;
    lastUpdate = current;
    setLibraryStatus(
      library,
      withOutdated(
        {
          phase,
          done: progress.done,
          total: progress.total,
        },
        outdated,
      ),
    );
  };
}

async function indexLibrary(
  library: LibraryHead,
  sync: boolean,
  headIsCurrent: boolean,
  forceSync = false,
): Promise<IndexedLibrary> {
  const previous = await existingIndex(library.id);
  const cachedHead =
    previous?.syncedHead ?? (await cachedPublicationHead(library.id));
  const outdated = Boolean(
    headIsCurrent && cachedHead && cachedHead !== library.head,
  );
  if (!sync && previous?.complete && searchIndexHasCurrentFormat(previous)) {
    setLibraryStatus(
      library.id,
      withOutdated(
        {
          phase: "ready",
          done: previous.files.length,
          total: previous.files.length,
        },
        outdated,
      ),
    );
    return previous;
  }
  if (
    headIsCurrent &&
    previous?.complete &&
    searchIndexHasCurrentFormat(previous) &&
    previous.syncedHead === library.head &&
    !forceSync
  ) {
    setLibraryStatus(library.id, {
      phase: "ready",
      done: previous.files.length,
      total: previous.files.length,
    });
    return previous;
  }

  setLibraryStatus(
    library.id,
    withOutdated(sync ? { phase: "syncing" } : { phase: "indexing" }, outdated),
  );
  const store = new BrowserPublicationStore(library.id);
  try {
    let synced = false;
    let syncFailed = false;
    if (sync) {
      try {
        await syncLibraryPublication(
          library,
          store,
          location.origin,
          browserFetch,
          {
            onProgress: throttledProgressStatus(
              library.id,
              "syncing",
              outdated,
            ),
          },
        );
        synced = true;
      } catch {
        syncFailed = true;
        if (previous) {
          setLibraryStatus(
            library.id,
            statusForFailure(headIsCurrent, previous.files.length, outdated),
          );
          return previous;
        }
      }
    }
    setLibraryStatus(library.id, withOutdated({ phase: "indexing" }, outdated));
    const metadata = await store.listMetadata();
    const files: SearchIndexInputFile[] = metadata.map((file) => ({
      path: file.path,
      fingerprint: `sha256:${file.sha256 || library.head}`,
      ...(file.sha256 ? { contentHash: file.sha256 } : {}),
      ...(file.version ? { commit: file.version } : {}),
    }));
    const updated = await updateSearchIndexFiles({
      library: library.id,
      commit: library.head,
      files,
      existing: previous ?? emptySearchIndexLibrary(),
      readMany: async (paths) => {
        const contents = await store.getMany(paths);
        return new Map(
          [...contents].map(([path, file]) => [path, file.bytes] as const),
        );
      },
      onProgress: throttledProgressStatus(library.id, "indexing", outdated),
    });
    const next: IndexedLibrary = { ...updated.data };
    if (synced) next.syncedHead = library.head;
    if (sync && !synced && !previous) next.complete = false;
    await saveIndex(library.id, previous, next);
    setLibraryStatus(
      library.id,
      syncFailed
        ? statusForFailure(headIsCurrent, next.files.length, outdated)
        : withOutdated(
            {
              phase: "ready",
              done: next.files.length,
              total: next.files.length,
            },
            outdated && !synced,
          ),
    );
    return next;
  } catch {
    const fallback = previous ?? emptySearchIndexLibrary();
    setLibraryStatus(
      library.id,
      statusForFailure(headIsCurrent, fallback.files.length, outdated),
    );
    return fallback;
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
  if (descriptor.permissionNeeded) {
    setLibraryStatus(descriptor.id, { phase: "ready", done: 0, total: 0 });
    return { ...emptySearchIndexLibrary(), complete: true };
  }
  const previous = await existingIndex(descriptor.id);
  setLibraryStatus(descriptor.id, { phase: "indexing" });
  try {
    const files = await localInputFiles(descriptor);
    const updated = await updateSearchIndexFiles({
      library: descriptor.id,
      commit: LOCAL_SONG_COMMIT,
      files,
      existing: previous ?? emptySearchIndexLibrary(),
      read: (path) => descriptor.backend.read(path),
      onProgress: throttledProgressStatus(descriptor.id, "indexing"),
    });
    await saveIndex(descriptor.id, previous, updated.data);
    setLibraryStatus(descriptor.id, {
      phase: "ready",
      done: updated.data.files.length,
      total: updated.data.files.length,
    });
    return updated.data;
  } catch {
    const fallback = previous ?? emptySearchIndexLibrary();
    setLibraryStatus(descriptor.id, {
      phase: "error",
      done: fallback.files.length,
      total: fallback.files.length,
    });
    return fallback;
  }
}

async function indexLibraries(
  heads: LibraryHead[],
  sync: boolean,
  headsAreCurrent = false,
  prioritized: ReadonlySet<string> = new Set(),
  forced: ReadonlySet<string> = new Set(),
) {
  await localRepositories.init();
  const uiConfig = await loadUiConfig(browserFetch).catch(() => undefined);
  const localDescriptors = localRepositories.listDescriptors({
    browserLibraries: uiConfig?.features.browserLibraries ?? true,
    localFiles: uiConfig?.features.localFiles ?? true,
  });
  libraryNames = Object.fromEntries([
    ...heads.map((library) => [library.id, library.name] as const),
    ...localDescriptors.map(
      (descriptor) => [descriptor.id, descriptor.name] as const,
    ),
  ]);
  const enabledHeads = heads.filter(
    (library) => isLibraryEnabled(library.id) || forced.has(library.id),
  );
  const enabledLocal = localDescriptors.filter(
    (descriptor) =>
      isLibraryEnabled(descriptor.id) || forced.has(descriptor.id),
  );
  const currentIds = new Set([
    ...heads.map((library) => library.id),
    ...localDescriptors.map((descriptor) => descriptor.id),
  ]);
  removeMissingStatuses(currentIds);
  await Promise.all(
    heads.map(async (library) => {
      if (isLibraryEnabled(library.id) || forced.has(library.id)) return;
      const previous = await existingIndex(library.id);
      const cachedHead =
        previous?.syncedHead ?? (await cachedPublicationHead(library.id));
      setLibraryStatus(
        library.id,
        withOutdated(
          { phase: "disabled" },
          Boolean(headsAreCurrent && cachedHead && cachedHead !== library.head),
        ),
      );
    }),
  );
  for (const descriptor of localDescriptors) {
    if (!isLibraryEnabled(descriptor.id) && !forced.has(descriptor.id))
      setLibraryStatus(descriptor.id, { phase: "disabled" });
  }
  for (const library of enabledHeads)
    setLibraryStatus(library.id, { phase: "waiting" });
  for (const descriptor of enabledLocal)
    setLibraryStatus(descriptor.id, { phase: "waiting" });
  async function mapPrioritized<T, R>(
    items: readonly T[],
    id: (item: T) => string,
    run: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const first = items.filter((item) => prioritized.has(id(item)));
    const rest = items.filter((item) => !prioritized.has(id(item)));
    const firstResults: R[] = [];
    for (const item of first) firstResults.push(await run(item));
    const restResults = await Promise.all(rest.map(run));
    return [...firstResults, ...restResults];
  }

  const [serverIndexed, localIndexed] = await Promise.all([
    mapPrioritized(
      enabledHeads,
      (library) => library.id,
      async (library) =>
        [
          library.id,
          await indexLibrary(
            library,
            sync,
            headsAreCurrent,
            prioritized.has(library.id),
          ),
        ] as const,
    ),
    mapPrioritized(
      enabledLocal,
      (descriptor) => descriptor.id,
      async (descriptor) =>
        [descriptor.id, await indexLocalLibrary(descriptor)] as const,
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
    indexedFiles = indexed.flatMap(([name, library]) =>
      library.files.map((file) => ({ ...file, library: name })),
    );
  }
  if (sync)
    cacheUnavailable = serverIndexed.some(([, library]) => !library.complete);
  ready = true;
}

async function refresh(sync: boolean) {
  loading = true;
  try {
    const librariesPromise = loadLibraries(browserFetch);
    if (!Object.keys(libraries).length)
      await indexLibraries(cachedLibraries().libraries, false);
    const result = await librariesPromise;
    if (result.reachable) connectivityState.server = "online";
    const prioritized = new Set(priorityLibraries);
    const forced = new Set(forcedLibraries);
    priorityLibraries = [];
    forcedLibraries = [];
    await indexLibraries(
      result.libraries,
      sync,
      result.reachable,
      prioritized,
      forced,
    );
    if (result.error && !result.libraries.length) {
      cacheUnavailable = true;
    }
  } finally {
    loading = false;
  }
}

export function refreshGlobalSearchIndex(
  priorityLibrary?: string,
  includeDisabled = false,
  sync = automaticLibrarySyncEnabled(),
): Promise<void> {
  if (sync) refreshSyncRequested = true;
  if (priorityLibrary && !priorityLibraries.includes(priorityLibrary))
    priorityLibraries.push(priorityLibrary);
  if (
    priorityLibrary &&
    includeDisabled &&
    !forcedLibraries.includes(priorityLibrary)
  )
    forcedLibraries.push(priorityLibrary);
  if (refreshing) {
    refreshAgain = true;
    return refreshing;
  }
  refreshing = (async () => {
    try {
      do {
        refreshAgain = false;
        const syncRequested = refreshSyncRequested;
        refreshSyncRequested = false;
        await refresh(syncRequested);
      } while (refreshAgain);
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}
