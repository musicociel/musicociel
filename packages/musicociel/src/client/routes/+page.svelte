<script lang="ts">
  import { resolve } from "$app/paths";
  import { goto } from "$app/navigation";
  import { SvelteMap } from "svelte/reactivity";
  import { onMount } from "svelte";
  import {
    ChevronLeft,
    ChevronRight,
    Columns3,
    EllipsisVertical,
    FileUp,
    FolderOpen,
    Library,
    Lock,
    Play,
    Plus,
    RefreshCw,
    Search,
  } from "@lucide/svelte";
  import {
    authHeaders,
    appBaseUrl,
    appLink,
    browserFetch,
    checkServerReachability,
    hasLibraryRight,
    loadApiConfig,
    loadLibraries,
    type ApiConfig,
    type LibraryHead,
  } from "#lib/api";
  import {
    cachedLibraryFor,
    readLibraryCache,
    scanRepository,
    syncLibraryPublication,
    type CachedLibrary,
  } from "#lib/library";
  import {
    LOCAL_FILE_ACCEPT,
    localRepositories,
    supportsDirectoryPicker,
    isLocalLibraryId,
    supportsOpenFilePicker,
    type LocalLibraryDescriptor,
    type OpenedLocalFile,
  } from "#lib/local-repositories";
  import { importFilesIntoLibrary } from "#lib/library-transfer";
  import {
    listLocalSessions,
    LOCAL_SESSIONS_STORAGE_KEY,
    type PersistedLocalSession,
  } from "#lib/local-sessions";
  import {
    DEFAULT_SONG_TABLE_SETTINGS,
    parseSongTableSettings,
    songTablePage,
    songTableRows,
    songTableValue,
    SONG_TABLE_PAGE_SIZE,
    type SongTableColumn,
    type SongTableKind,
    type SongTableSettings,
  } from "#lib/song-table";
  import { BrowserPublicationStore } from "#lib/storage";
  import { labelValue } from "#lib/label-value";
  import * as m from "#lib/paraglide/messages.js";
  import { formatDateTime } from "#lib/format-date";
  import { connectivityState } from "#lib/connectivity.svelte";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Drawer from "#lib/ui/Drawer.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import LibraryAccess from "#lib/ui/LibraryAccess.svelte";
  import SegmentedControl from "#lib/ui/SegmentedControl.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";

  let libraries = $state<LibraryHead[]>([]);
  let localLibraries = $state<LocalLibraryDescriptor[]>([]);
  let fileInput = $state<HTMLInputElement>();
  let folderInput = $state<HTMLInputElement>();
  let importInput = $state<HTMLInputElement>();
  let importTargetLibrary = $state("");
  let importStatus = $state("");
  const contents = new SvelteMap<string, CachedLibrary>();
  let query = $state("");
  let loading = $state(true);
  let error = $state("");
  let offline = $derived(connectivityState.server === "offline");
  let syncing = $state("");
  let apiConfig = $state<ApiConfig>();
  let addLibraryOpen = $state(false);
  let newLibraryName = $state("");
  let newLibraryPublic = $state(false);
  let libraryActionBusy = $state(false);
  let libraryActionError = $state("");
  let accessLibrary = $state<LibraryHead>();
  let libraryToRemove = $state<LibraryHead>();
  let globalSearchOpen = $state(false);
  let activeSessions = $state<
    Array<{
      id: string;
      title?: string;
      created: number | string;
      currentSong?: string;
      participants: number;
      rights: string[];
    }>
  >([]);
  let searchInput = $state<HTMLInputElement>();
  let tableSettings = $state<SongTableSettings>({
    ...DEFAULT_SONG_TABLE_SETTINGS,
    columns: [...DEFAULT_SONG_TABLE_SETTINGS.columns],
    sort: { ...DEFAULT_SONG_TABLE_SETTINGS.sort },
  });
  let tableSettingsLoaded = $state(false);
  let tablePageNumber = $state(0);
  let librariesOpen = $state(false);
  let columnsOpen = $state(false);
  const stores = new SvelteMap<string, BrowserPublicationStore>();
  const canCreateSession = $derived(
    Boolean(
      apiConfig?.features.sessions &&
      (apiConfig.superuser ||
        apiConfig.rights.server.includes("createSessions")),
    ),
  );
  const canManageLibraries = $derived(
    Boolean(
      apiConfig?.features.account &&
      (apiConfig.superuser || apiConfig.rights.server.includes("admin")),
    ),
  );

  function canEditLibrary(name: string): boolean {
    const library = libraries.find((item) => item.name === name);
    return Boolean(
      apiConfig?.superuser ||
      apiConfig?.rights.server.includes("edit") ||
      library?.rights?.edit ||
      hasLibraryRight(apiConfig?.rights.libraries, name, "edit"),
    );
  }

  function canManageLibrary(library: LibraryHead): boolean {
    return Boolean(
      canManageLibraries ||
      library.rights?.admin ||
      hasLibraryRight(apiConfig?.rights.libraries, library.name, "admin"),
    );
  }

  function libraryRightsForAccess(library: LibraryHead): string[] {
    const rights: string[] = [];
    if (library.rights?.view) rights.push("view");
    if (library.rights?.edit) rights.push("edit");
    if (library.rights?.admin) rights.push("admin");
    return rights;
  }

  function storeFor(name: string): BrowserPublicationStore {
    let store = stores.get(name);
    if (!store) {
      store = new BrowserPublicationStore(name);
      stores.set(name, store);
    }
    return store;
  }

  function contentFor(name: string): CachedLibrary {
    return cachedLibraryFor(contents, name);
  }

  const canUseLocalFiles = $derived(apiConfig?.features.localFiles ?? true);
  const canUseBrowserLibraries = $derived(
    apiConfig?.features.browserLibraries ?? true,
  );
  const canUseLocalSessions = $derived(
    apiConfig?.features.localSessions ?? true,
  );
  const canCreateRemoteSession = $derived(canCreateSession && !offline);
  const canStartAnySession = $derived(
    canCreateRemoteSession || canUseLocalSessions,
  );
  let activeLocalSessions = $state<PersistedLocalSession[]>([]);
  function sessionCreatedMs(value: number | string): number {
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  const allLiveSessions = $derived.by(() => {
    const items: Array<{
      id: string;
      title: string;
      created: number | string;
      currentSong?: string;
      participants?: number;
      local: boolean;
    }> = [
      ...activeSessions.map((session) => ({
        id: session.id,
        title: session.title ?? "",
        created: session.created,
        currentSong: session.currentSong,
        participants: session.participants,
        local: false,
      })),
      ...(canUseLocalSessions
        ? activeLocalSessions.map((session) => {
            const liveEntry = session.plan.find(
              (entry) => entry.id === session.state.entry,
            );
            return {
              id: session.id,
              title: session.title,
              created: session.createdAt,
              currentSong: liveEntry?.title || liveEntry?.path,
              local: true,
            };
          })
        : []),
    ];
    return items.sort(
      (a, b) => sessionCreatedMs(b.created) - sessionCreatedMs(a.created),
    );
  });

  function libraryDisplayName(id: string): string {
    const local = localLibraries.find((item) => item.id === id);
    return local ? local.name : id;
  }

  function localLibraryBadge(descriptor: LocalLibraryDescriptor): string {
    if (descriptor.kind === "indexeddb" || descriptor.kind === "opfs")
      return m.browserLibraryBadge();
    if (descriptor.kind === "fs-folder") return m.localFolderBadge();
    if (descriptor.kind === "snapshot-folder") return m.readOnlyFolderBadge();
    return m.openedFilesBadge();
  }

  async function refreshLocalLibraries() {
    await localRepositories.init();
    activeLocalSessions = canUseLocalSessions ? listLocalSessions() : [];
    const descriptors = localRepositories.listDescriptors({
      browserLibraries: canUseBrowserLibraries,
      localFiles: canUseLocalFiles,
      browserLibraryLabel: m.localLibraryName(),
      openedFilesLabel: m.openedFilesLibraryName(),
    });
    localLibraries = descriptors;
    for (const descriptor of descriptors) {
      if (descriptor.permissionNeeded) {
        contents.set(descriptor.id, { songs: [], setlists: [] });
        continue;
      }
      try {
        contents.set(descriptor.id, await scanRepository(descriptor.backend));
      } catch (cause) {
        console.error(
          `Could not scan local library "${descriptor.name}"`,
          cause,
        );
        contents.set(descriptor.id, { songs: [], setlists: [] });
      }
    }
  }

  async function openOpenedFilesResult(opened: OpenedLocalFile[]) {
    if (opened.length === 0) return;
    await refreshLocalLibraries();
    librariesOpen = false;
    if (opened.length === 1) {
      const target = opened[0]!;
      if (target.path.toLowerCase().endsWith(".musicociel")) {
        await goto(
          resolve("/lib/[library]/setlist/[...path]", {
            library: target.library,
            path: target.path,
          }),
        );
      } else {
        await goto(
          resolve("/lib/[library]/song/[...path]", {
            library: target.library,
            path: target.path,
          }),
        );
      }
    }
  }

  async function triggerOpenFiles() {
    if (!canUseLocalFiles) return;
    if (supportsOpenFilePicker()) {
      try {
        const opened = await localRepositories.pickAndOpenFiles();
        await openOpenedFilesResult(opened);
        return;
      } catch (cause) {
        console.error("Could not open local files", cause);
      }
    }
    fileInput?.click();
  }

  async function handleFileInputChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files?.length) return;
    try {
      const opened = await localRepositories.openFilesFromInput(files);
      await openOpenedFilesResult(opened);
    } finally {
      input.value = "";
    }
  }

  async function triggerOpenFolder() {
    if (!canUseLocalFiles) return;
    if (supportsDirectoryPicker()) {
      try {
        const descriptor = await localRepositories.pickAndOpenFolder();
        if (descriptor) {
          await refreshLocalLibraries();
        }
        return;
      } catch (cause) {
        console.error("Could not open local folder", cause);
      }
    }
    folderInput?.click();
  }

  async function handleFolderInputChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files?.length) return;
    try {
      const descriptor = await localRepositories.openFolderSnapshot(
        files,
        m.localFolderBadge(),
      );
      if (descriptor) await refreshLocalLibraries();
    } finally {
      input.value = "";
    }
  }

  async function reconnectLocalFolder(id: string) {
    const granted = await localRepositories.requestFolderPermission(id);
    if (granted) await refreshLocalLibraries();
  }

  async function unmountLocalFolder(id: string) {
    await localRepositories.unmountFolder(id);
    contents.delete(id);
    await refreshLocalLibraries();
  }

  function triggerImportIntoLibrary(targetLibrary: string) {
    importTargetLibrary = targetLibrary;
    importStatus = "";
    importInput?.click();
  }

  async function handleImportInputChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = input.files;
    const target = importTargetLibrary;
    if (!files?.length || !target) return;
    libraryActionError = "";
    try {
      const result = await importFilesIntoLibrary(target, files);
      if (result.imported > 0) {
        importStatus = m.importedFilesCount({ count: result.imported });
        await refresh();
      }
      if (result.failed > 0) {
        libraryActionError = m.saveError();
      }
    } finally {
      input.value = "";
      importTargetLibrary = "";
    }
  }

  async function closeOpenedFiles() {
    localRepositories.clearOpenedFiles();
    contents.delete("local:files");
    await refreshLocalLibraries();
  }

  const tableRows = $derived(
    songTableRows([
      ...libraries.map((library) => ({
        name: library.name,
        content: contentFor(library.name),
      })),
      ...localLibraries.map((library) => ({
        name: library.id,
        content: contentFor(library.id),
      })),
    ]),
  );
  const tablePage = $derived(
    songTablePage(tableRows, {
      query,
      kind: tableSettings.kind,
      sort: tableSettings.sort,
      page: tablePageNumber,
      pageSize: SONG_TABLE_PAGE_SIZE,
    }),
  );
  const editableServerLibraries = $derived(
    libraries
      .filter((library) => canEditLibrary(library.name))
      .map((library) => ({ id: library.name, label: library.name })),
  );
  const editableLibraries = $derived([
    ...editableServerLibraries,
    ...localLibraries
      .filter((library) => {
        if (!library.canEdit || library.kind === "local-files") return false;
        if (
          (library.kind === "indexeddb" || library.kind === "opfs") &&
          editableServerLibraries.length > 0
        ) {
          const cached = contentFor(library.id);
          return cached.songs.length > 0 || cached.setlists.length > 0;
        }
        return true;
      })
      .map((library) => ({ id: library.id, label: library.name })),
  ]);
  const tableColumns = $derived(
    tableSettings.columns.filter(
      (column) =>
        tableSettings.kind !== "setlist" ||
        (column !== "artist" && column !== "key"),
    ),
  );
  const columnOptions = $derived(
    tableSettings.kind === "setlist"
      ? (["library", "folder", "file"] as SongTableColumn[])
      : (["artist", "key", "library", "folder", "file"] as SongTableColumn[]),
  );
  function tableColumnWidth(
    column: SongTableColumn | "actions",
  ): string | undefined {
    if (column === "key") return "3.5em";
    if (column === "actions") return "3rem";

    const flexibleColumns = tableColumns.filter((item) => item !== "key");
    if (column !== "title" || flexibleColumns.length === 1) return undefined;
    return `${flexibleColumns.length === 2 ? 60 : 50}%`;
  }
  let visibleLibraries = $derived(
    libraries.map((library) => {
      return {
        ...library,
        canEdit: canEditLibrary(library.name),
        canManage: canManageLibrary(library),
      };
    }),
  );

  function showTablePage(page: number) {
    tablePageNumber = page;
    document.getElementById("main")?.scrollTo({ top: 0 });
  }

  function setTableKind(value: string) {
    if (value !== "song" && value !== "setlist") return;
    tableSettings = { ...tableSettings, kind: value as SongTableKind };
    tablePageNumber = 0;
  }

  function sortBy(column: SongTableColumn) {
    tableSettings = {
      ...tableSettings,
      sort: {
        column,
        descending:
          tableSettings.sort.column === column
            ? !tableSettings.sort.descending
            : false,
      },
    };
    tablePageNumber = 0;
  }

  function toggleColumn(column: SongTableColumn) {
    if (column === "title") return;
    const columns = tableSettings.columns.includes(column)
      ? tableSettings.columns.filter((item) => item !== column)
      : [...tableSettings.columns, column];
    tableSettings = { ...tableSettings, columns };
  }

  $effect(() => {
    if (tableSettingsLoaded)
      localStorage.setItem(
        "musicociel.songTable",
        JSON.stringify(tableSettings),
      );
  });

  async function refresh() {
    loading = true;
    error = "";
    const syncErrors: string[] = [];
    const cacheErrors: string[] = [];
    let accountError = "";
    try {
      apiConfig = await loadApiConfig();
    } catch (cause) {
      console.error("Could not load account permissions", cause);
      accountError = cause instanceof Error ? cause.message : String(cause);
    }
    if (!apiConfig?.features.sessions) {
      activeSessions = [];
    } else {
      try {
        const response = await fetch("/api/sessions", { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        activeSessions = (await response.json()) as typeof activeSessions;
      } catch (cause) {
        console.error("Could not load active sessions", cause);
        activeSessions = [];
      }
    }
    const libraryResult = await loadLibraries();
    libraries = libraryResult.libraries;
    connectivityState.server = libraryResult.reachable ? "online" : "offline";
    await refreshLocalLibraries();
    if (libraryResult.error) {
      console.error("Could not load libraries", libraryResult.error);
      if (libraryResult.reachable) {
        syncErrors.push(
          libraryResult.error instanceof Error
            ? libraryResult.error.message
            : String(libraryResult.error),
        );
      }
    }
    if (!libraries.length && !libraryResult.reachable) {
      if (libraryResult.error && !localLibraries.length)
        error = m.errorDetails({
          message:
            libraryResult.error instanceof Error
              ? libraryResult.error.message
              : String(libraryResult.error),
        });
      syncing = "";
      loading = false;
      return;
    }
    for (const library of libraries) {
      syncing = library.name;
      const store = storeFor(library.name);
      if (libraryResult.reachable) {
        try {
          await syncLibraryPublication(
            library,
            store,
            location.origin,
            browserFetch,
          );
        } catch (cause) {
          console.error(`Could not sync library "${library.name}"`, cause);
          syncErrors.push(
            labelValue(
              library.name,
              cause instanceof Error ? cause.message : String(cause),
            ),
          );
        }
      }
      try {
        contents.set(library.name, await readLibraryCache(store));
      } catch (cause) {
        console.error(`Could not read cached library "${library.name}"`, cause);
        cacheErrors.push(
          labelValue(
            library.name,
            cause instanceof Error ? cause.message : String(cause),
          ),
        );
        contents.set(library.name, { songs: [], setlists: [] });
      }
    }
    if (syncErrors.length) {
      const reachability = await checkServerReachability();
      connectivityState.server = reachability.reachable ? "online" : "offline";
      if (!reachability.reachable)
        console.error("Server became unreachable during library sync", {
          syncError: syncErrors[0],
          reachabilityError: reachability.error,
        });
      if (reachability.reachable)
        error = m.syncFailed({ message: syncErrors[0]! });
    }
    if (cacheErrors.length)
      error = m.errorDetails({ message: cacheErrors[0]! });
    else if (accountError && !syncErrors.length)
      error = m.errorDetails({ message: accountError });
    syncing = "";
    loading = false;
  }

  function canStartRemoteForSetlist(library: string): boolean {
    return canCreateRemoteSession && !isLocalLibraryId(library);
  }

  function startFromSetlist(library: string, setlist: string, local = false) {
    const base = appBaseUrl();
    const target = appLink(
      base,
      local ? "/session/local:new" : "/session/new",
      {
        library,
        setlist,
      },
    );
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    void goto(target);
  }

  async function createLibrary(event: Event) {
    event.preventDefault();
    if (!canManageLibraries || libraryActionBusy) return;
    libraryActionBusy = true;
    libraryActionError = "";
    try {
      const response = await fetch("/api/libraries", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          name: newLibraryName.trim(),
          public: newLibraryPublic,
        }),
      });
      if (response.status === 409) {
        libraryActionError = m.libraryExists();
        return;
      }
      if (response.status === 400) {
        const result = (await response.json()) as { error?: string };
        libraryActionError =
          result.error === "invalid_name"
            ? m.invalidLibraryName()
            : m.libraryCreateFailed();
        return;
      }
      if (!response.ok) throw new Error("Could not create library");
      addLibraryOpen = false;
      newLibraryName = "";
      newLibraryPublic = false;
      await refresh();
    } catch {
      libraryActionError = m.libraryCreateFailed();
    } finally {
      libraryActionBusy = false;
    }
  }

  async function changeLibraryVisibility(library: LibraryHead) {
    if (
      !canManageLibraries ||
      library.source !== "managed" ||
      libraryActionBusy
    )
      return;
    libraryActionBusy = true;
    libraryActionError = "";
    try {
      const response = await fetch(
        `/api/libraries/${encodeURIComponent(library.name)}`,
        {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ public: !library.public }),
        },
      );
      if (!response.ok) throw new Error("Could not update library visibility");
      await refresh();
    } catch {
      libraryActionError = m.libraryPublicUpdateFailed();
    } finally {
      libraryActionBusy = false;
    }
  }

  function requestRemoveLibrary(library: LibraryHead) {
    if (
      !canManageLibraries ||
      library.source !== "managed" ||
      libraryActionBusy
    )
      return;
    libraryActionError = "";
    libraryToRemove = library;
  }

  async function removeLibrary() {
    const library = libraryToRemove;
    if (!library || !canManageLibraries || libraryActionBusy) return;
    libraryActionBusy = true;
    libraryActionError = "";
    try {
      const response = await fetch(
        `/api/libraries/${encodeURIComponent(library.name)}`,
        { method: "DELETE", headers: authHeaders() },
      );
      if (!response.ok) throw new Error("Could not remove library");
      const store = stores.get(library.name);
      if (store) {
        try {
          for (const path of await store.list()) await store.delete(path);
        } catch (cause) {
          console.warn(
            "Could not evict removed library from offline cache",
            cause,
          );
        } finally {
          await store.close().catch(() => undefined);
          stores.delete(library.name);
        }
      }
      if (accessLibrary?.name === library.name) accessLibrary = undefined;
      libraryToRemove = undefined;
      await refresh();
    } catch {
      libraryActionError = m.libraryRemoveFailed();
    } finally {
      libraryActionBusy = false;
    }
  }

  function openLibraryAccess(library: LibraryHead) {
    accessLibrary = library;
  }

  onMount(() => {
    tableSettings = parseSongTableSettings(
      localStorage.getItem("musicociel.songTable"),
    );
    tableSettingsLoaded = true;
    if (window.matchMedia("(min-width: 768px)").matches)
      requestAnimationFrame(() => searchInput?.focus());
    const syncLocalSessions = (event: Event) => {
      const key = (event as Event & { key?: string | null }).key;
      if (key === LOCAL_SESSIONS_STORAGE_KEY || key === null) {
        activeLocalSessions = canUseLocalSessions ? listLocalSessions() : [];
      }
    };
    window.addEventListener("storage", syncLocalSessions);
    void refresh();
    return () => {
      window.removeEventListener("storage", syncLocalSessions);
      for (const store of stores.values()) void store.close();
    };
  });
</script>

<svelte:head>
  <title>{m.home()} · {m.appName()}</title>
</svelte:head>

<div
  class="flex min-h-full flex-col gap-3 px-3 py-3 max-sm:px-1.5 md:gap-4 md:px-4 md:py-4"
>
  <div
    data-song-table-toolbar
    class="flex min-w-0 items-center gap-1 max-sm:gap-px max-[420px]:flex-wrap max-[420px]:gap-x-px max-[420px]:gap-y-1"
  >
    <label
      class="relative min-w-0 flex-1 max-[420px]:basis-full max-[420px]:flex-none"
    >
      <span class="sr-only">{m.search()}</span>
      <Search
        size={16}
        class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500"
        aria-hidden="true"
      />
      <input
        bind:this={searchInput}
        bind:value={query}
        oninput={() => (tablePageNumber = 0)}
        aria-label={m.search()}
        placeholder={m.searchSongsShort()}
        class="min-h-10 min-w-0 w-full rounded-lg border border-neutral-200 bg-white pl-9 pr-2 text-sm shadow-sm placeholder:text-neutral-500 focus-visible:outline-2 focus-visible:outline-brand-500 max-sm:pl-8 max-sm:pr-1 max-sm:text-xs dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder:text-neutral-400"
      />
    </label>
    <SegmentedControl
      ariaLabel={m.songs()}
      compactOnSmallScreen
      options={[
        { value: "song", label: m.songs() },
        { value: "setlist", label: m.setlists() },
      ]}
      value={tableSettings.kind}
      onChange={setTableKind}
    />
    <details
      class="relative shrink-0"
      data-song-table-action
      bind:open={columnsOpen}
    >
      <summary
        class="flex min-h-10 min-w-10 list-none items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 max-sm:min-h-8 max-sm:min-w-8 dark:text-neutral-300 dark:hover:bg-neutral-800"
        aria-label={m.columns()}
        title={m.columns()}
      >
        <Columns3 size={19} aria-hidden="true" />
      </summary>
      <div
        class="absolute top-full left-0 z-20 mt-1 grid min-w-44 sm:right-0 sm:left-auto gap-2 rounded-lg border border-neutral-200 bg-white p-3 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
      >
        {#each columnOptions as column (column)}
          <label class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={tableSettings.columns.includes(column)}
              onchange={() => toggleColumn(column)}
            />
            {column === "artist"
              ? m.artist()
              : column === "key"
                ? m.key()
                : column === "library"
                  ? m.library()
                  : column === "folder"
                    ? m.folder()
                    : m.fileName()}
          </label>
        {/each}
      </div>
    </details>
    <IconButton
      icon={Library}
      label={m.libraries()}
      pressed={librariesOpen}
      expanded={librariesOpen}
      controls="libraries-panel"
      class="max-sm:min-h-8 max-sm:min-w-8"
      onclick={() => (librariesOpen = true)}
    />
    {#if canCreateRemoteSession && canUseLocalSessions}
      <details class="relative shrink-0">
        <summary
          class="flex min-h-10 min-w-10 cursor-pointer list-none items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 max-sm:min-h-8 max-sm:min-w-8 dark:text-neutral-300 dark:hover:bg-neutral-800"
          aria-label={m.newSession()}
          title={m.newSession()}
        >
          <Play size={18} fill="currentColor" aria-hidden="true" />
        </summary>
        <div
          class="absolute right-0 top-full z-20 grid min-w-44 gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
        >
          <a
            class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
            href={resolve("/session/[room]", { room: "new" })}
          >
            {m.remoteSession()}
          </a>
          <a
            class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
            href={resolve("/session/[room]", { room: "local:new" })}
          >
            {m.localSession()}
          </a>
        </div>
      </details>
    {:else if canStartAnySession}
      <a
        href={resolve("/session/[room]", {
          room: canCreateRemoteSession ? "new" : "local:new",
        })}
        aria-label={m.newSession()}
        title={m.newSession()}
        class="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 max-sm:min-h-8 max-sm:min-w-8 dark:text-neutral-300 dark:hover:bg-neutral-800"
      >
        <Play size={18} fill="currentColor" aria-hidden="true" />
      </a>
    {/if}
    {#if editableLibraries.length === 1}
      <a
        href={resolve("/lib/[library]/edit/[...path]", {
          library: editableLibraries[0]!.id,
          path: "new",
        })}
        aria-label={m.newSong()}
        title={m.newSong()}
        class="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 max-sm:min-h-8 max-sm:min-w-8 dark:text-neutral-300 dark:hover:bg-neutral-800"
      >
        <Plus size={20} aria-hidden="true" />
      </a>
    {:else if editableLibraries.length > 1}
      <details class="relative shrink-0">
        <summary
          class="flex min-h-10 min-w-10 list-none items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 max-sm:min-h-8 max-sm:min-w-8 dark:text-neutral-300 dark:hover:bg-neutral-800"
          aria-label={m.newSong()}
          title={m.newSong()}
        >
          <Plus size={20} aria-hidden="true" />
        </summary>
        <div
          class="absolute right-0 top-full z-20 grid min-w-40 gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
        >
          {#each editableLibraries as library (library.id)}
            <a
              class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
              href={resolve("/lib/[library]/edit/[...path]", {
                library: library.id,
                path: "new",
              })}
            >
              {library.label}
            </a>
          {/each}
        </div>
      </details>
    {/if}
  </div>

  {#if offline}
    <p
      class="flex flex-wrap items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300"
      role="status"
    >
      <Badge variant="danger">{m.offline()}</Badge>
      <span>{m.offlineSaved()}</span>
    </p>
  {/if}
  {#if error}
    <p
      class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
      role="alert"
    >
      {error}
    </p>
  {/if}
  {#if libraryActionError}
    <p
      class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
      role="alert"
    >
      {libraryActionError}
    </p>
  {/if}
  {#if loading}
    <span class="sr-only" role="status">{m.loading()}</span>
  {/if}

  {#if allLiveSessions.length}
    <section
      class="min-w-0 rounded-lg border border-brand-200 bg-brand-50 p-3 dark:border-brand-900 dark:bg-brand-950 md:p-4"
      aria-labelledby="live-sessions-heading"
    >
      <header class="mb-2 flex items-center justify-between gap-3">
        <h2 id="live-sessions-heading" class="text-base font-semibold">
          {m.liveSessions()}
        </h2>
        <Badge variant="brand">{allLiveSessions.length}</Badge>
      </header>
      <ul class="grid gap-1">
        {#each allLiveSessions as session (session.id)}
          <li>
            <a
              href={resolve("/session/[room]", { room: session.id })}
              class="flex min-h-12 min-w-0 items-center justify-between gap-3 rounded-lg px-3 py-2 hover:bg-white/70 dark:hover:bg-neutral-900"
            >
              <span class="min-w-0">
                <span class="block truncate text-sm font-semibold">
                  {session.title ||
                    m.sessionAt({ date: formatDateTime(session.created) })}
                </span>
                {#if session.currentSong}
                  <span
                    class="block truncate text-xs text-neutral-600 dark:text-neutral-300"
                  >
                    {session.currentSong}
                  </span>
                {/if}
              </span>
              <span class="flex shrink-0 items-center gap-2">
                {#if session.local}
                  <Badge>{m.localSessionBadge()}</Badge>
                {:else}
                  <Badge>{session.participants}</Badge>
                {/if}
                <span
                  class="hidden text-xs font-semibold text-brand-800 sm:inline dark:text-brand-200"
                >
                  {m.joinSession()}
                </span>
              </span>
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if tablePage.total === 0}
    <p
      class="rounded-lg border border-dashed border-neutral-300 p-4 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
    >
      {libraries.length === 0
        ? offline
          ? m.offlineSaved()
          : m.noLibraries()
        : query
          ? tableSettings.kind === "setlist"
            ? m.emptySetlistSearch()
            : m.emptySearch()
          : tableSettings.kind === "setlist"
            ? m.emptySetlists()
            : m.noSongs()}
    </p>
  {:else}
    <div
      class="rounded-lg border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900"
    >
      <table class="w-full table-fixed text-left text-sm">
        <colgroup>
          {#each tableColumns as column (column)}
            <col style:width={tableColumnWidth(column)} />
          {/each}
          {#if tableSettings.kind === "setlist" && canStartAnySession}
            <col style:width={tableColumnWidth("actions")} />
          {/if}
        </colgroup>
        <thead
          class="border-b border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-800/60"
        >
          <tr>
            {#each tableColumns as column (column)}
              <th
                scope="col"
                aria-sort={tableSettings.sort.column === column
                  ? tableSettings.sort.descending
                    ? "descending"
                    : "ascending"
                  : "none"}
                class="px-2 py-2 text-xs font-semibold text-neutral-600 dark:text-neutral-300"
              >
                <button
                  type="button"
                  class="max-w-full truncate text-left hover:text-brand-800 dark:hover:text-brand-200"
                  onclick={() => sortBy(column)}
                >
                  {column === "title"
                    ? m.title()
                    : column === "artist"
                      ? m.artist()
                      : column === "key"
                        ? m.key()
                        : column === "library"
                          ? m.library()
                          : column === "folder"
                            ? m.folder()
                            : m.fileName()}
                </button>
              </th>
            {/each}
            {#if tableSettings.kind === "setlist" && canStartAnySession}
              <th aria-label={m.actions()}></th>
            {/if}
          </tr>
        </thead>
        <tbody class="divide-y divide-neutral-100 dark:divide-neutral-800">
          {#each tablePage.rows as row (`${row.library}/${row.path}`)}
            <tr>
              {#each tableColumns as column (column)}
                <td class="min-w-0 px-2 py-2 align-middle">
                  {#if column === "title"}
                    <a
                      href={row.kind === "song"
                        ? resolve("/lib/[library]/song/[...path]", {
                            library: row.library,
                            path: row.path,
                          })
                        : resolve("/lib/[library]/setlist/[...path]", {
                            library: row.library,
                            path: row.path,
                          })}
                      class="line-clamp-2 break-normal font-medium leading-5 hover:text-brand-800 dark:hover:text-brand-200"
                    >
                      {row.title}
                    </a>
                  {:else}
                    <span
                      class="block truncate whitespace-nowrap text-neutral-600 dark:text-neutral-300"
                    >
                      {column === "library"
                        ? libraryDisplayName(row.library)
                        : songTableValue(row, column)}
                    </span>
                  {/if}
                </td>
              {/each}
              {#if row.kind === "setlist" && canStartAnySession}
                <td class="px-1">
                  {#if canStartRemoteForSetlist(row.library) && canUseLocalSessions}
                    <details class="relative">
                      <summary
                        aria-label={m.startFromSetlist()}
                        title={m.startFromSetlist()}
                        class="flex min-h-10 min-w-10 cursor-pointer list-none items-center justify-center rounded-lg text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
                      >
                        <Play
                          size={16}
                          fill="currentColor"
                          aria-hidden="true"
                        />
                      </summary>
                      <div
                        class="absolute right-0 top-full z-20 grid min-w-44 gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                      >
                        <button
                          type="button"
                          class="flex min-h-10 items-center rounded-md px-3 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                          onclick={() =>
                            startFromSetlist(row.library, row.path, false)}
                        >
                          {m.remoteSession()}
                        </button>
                        <button
                          type="button"
                          class="flex min-h-10 items-center rounded-md px-3 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                          onclick={() =>
                            startFromSetlist(row.library, row.path, true)}
                        >
                          {m.localSession()}
                        </button>
                      </div>
                    </details>
                  {:else if canStartRemoteForSetlist(row.library) || canUseLocalSessions}
                    <button
                      type="button"
                      aria-label={m.startFromSetlist()}
                      title={m.startFromSetlist()}
                      class="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
                      onclick={() =>
                        startFromSetlist(
                          row.library,
                          row.path,
                          !canStartRemoteForSetlist(row.library),
                        )}
                    >
                      <Play size={16} fill="currentColor" aria-hidden="true" />
                    </button>
                  {/if}
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if tablePage.pageCount > 1}
      <nav
        class="flex items-center justify-center gap-3"
        aria-label={m.pages()}
      >
        <IconButton
          icon={ChevronLeft}
          label={m.previousPage()}
          disabled={tablePage.page === 0}
          onclick={() => showTablePage(tablePage.page - 1)}
        />
        <span class="text-sm tabular-nums">
          {tablePage.page + 1} / {tablePage.pageCount}
        </span>
        <IconButton
          icon={ChevronRight}
          label={m.nextPage()}
          disabled={tablePage.page >= tablePage.pageCount - 1}
          onclick={() => showTablePage(tablePage.page + 1)}
        />
      </nav>
    {/if}
  {/if}

  <Drawer
    id="libraries-panel"
    open={librariesOpen}
    title={m.libraries()}
    fullScreen
    onClose={() => (librariesOpen = false)}
  >
    <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <IconButton
          icon={RefreshCw}
          label={m.sync()}
          disabled={loading}
          class={loading ? "[&_svg]:animate-spin" : ""}
          onclick={refresh}
        />
        {#if canUseLocalFiles}
          <Button
            icon={FileUp}
            variant="secondary"
            onclick={() => void triggerOpenFiles()}
          >
            {m.openLocalFile()}
          </Button>
          <Button
            icon={FolderOpen}
            variant="secondary"
            onclick={() => void triggerOpenFolder()}
          >
            {m.openLocalFolder()}
          </Button>
          <input
            bind:this={fileInput}
            type="file"
            multiple
            accept={LOCAL_FILE_ACCEPT}
            class="sr-only"
            aria-label={m.openLocalFile()}
            onchange={(event) => void handleFileInputChange(event)}
          />
          <input
            bind:this={folderInput}
            type="file"
            multiple
            webkitdirectory
            class="sr-only"
            aria-label={m.openLocalFolder()}
            onchange={(event) => void handleFolderInputChange(event)}
          />
        {/if}
        <input
          bind:this={importInput}
          type="file"
          multiple
          accept={LOCAL_FILE_ACCEPT}
          class="sr-only"
          aria-label={m.importFiles()}
          onchange={(event) => void handleImportInputChange(event)}
        />
      </div>
      {#if canManageLibraries}
        <Button
          icon={Plus}
          variant="secondary"
          ariaLabel={m.addLibrary()}
          onclick={() => {
            newLibraryName = "";
            newLibraryPublic = false;
            libraryActionError = "";
            addLibraryOpen = true;
          }}
        >
          {m.addLibrary()}
        </Button>
      {/if}
    </div>
    {#if importStatus}
      <p
        class="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
        role="status"
      >
        {importStatus}
      </p>
    {/if}
    <div class="grid gap-3">
      {#if visibleLibraries.length || localLibraries.length}
        {#each localLibraries as local (local.id)}
          <section
            class="min-w-0 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:p-4"
          >
            <header class="flex items-center justify-between gap-3">
              <div class="flex min-w-0 items-center gap-2">
                <h2 class="truncate text-base font-semibold tracking-tight">
                  {local.name}
                </h2>
                <Badge>{localLibraryBadge(local)}</Badge>
              </div>
              <div class="flex shrink-0 items-center gap-1">
                {#if local.permissionNeeded}
                  <Button
                    variant="secondary"
                    onclick={() => void reconnectLocalFolder(local.id)}
                  >
                    {m.reconnectFolder()}
                  </Button>
                {/if}
                {#if local.canEdit && local.kind !== "local-files"}
                  <details class="relative shrink-0">
                    <summary
                      class="flex min-h-10 min-w-10 list-none items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
                    >
                      <Plus size={20} aria-hidden="true" />
                      <span class="sr-only">
                        {m.newSong()}, {m.newSetlist()}
                      </span>
                    </summary>
                    <div
                      class="absolute right-0 top-full z-20 mt-1 grid min-w-40 gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                    >
                      <a
                        class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        href={resolve("/lib/[library]/edit/[...path]", {
                          library: local.id,
                          path: "new",
                        })}
                      >
                        {m.newSong()}
                      </a>
                      <a
                        class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        href={resolve("/lib/[library]/setlist/[...path]", {
                          library: local.id,
                          path: "new",
                        })}
                      >
                        {m.newSetlist()}
                      </a>
                      <button
                        type="button"
                        class="flex min-h-10 items-center rounded-md px-3 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        onclick={(event) => {
                          event.currentTarget
                            .closest("details")
                            ?.removeAttribute("open");
                          triggerImportIntoLibrary(local.id);
                        }}
                      >
                        {m.importFiles()}
                      </button>
                    </div>
                  </details>
                {/if}
                {#if local.kind === "fs-folder" || local.kind === "snapshot-folder"}
                  <Button
                    variant="secondary"
                    onclick={() => void unmountLocalFolder(local.id)}
                  >
                    {m.unmountFolder()}
                  </Button>
                {:else if local.kind === "local-files"}
                  <Button
                    variant="secondary"
                    onclick={() => void closeOpenedFiles()}
                  >
                    {m.clearOpenedFiles()}
                  </Button>
                {/if}
              </div>
            </header>
          </section>
        {/each}
        {#each visibleLibraries as library (library.name)}
          <section
            class="min-w-0 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:p-4"
          >
            <header class="mb-2 flex items-center justify-between gap-3">
              <div class="flex min-w-0 items-center gap-2">
                <h2 class="truncate text-base font-semibold tracking-tight">
                  {library.name}
                </h2>
                {#if !library.public}
                  <Lock
                    size={15}
                    class="shrink-0 text-neutral-500"
                    aria-hidden="true"
                  />
                  <span class="sr-only">{m.privateLibrary()}</span>
                {/if}
                {#if syncing === library.name}
                  <span class="text-xs text-neutral-500">{m.syncing()}</span>
                {/if}
              </div>
              <div class="flex shrink-0 items-center gap-1">
                {#if library.canEdit}
                  <details class="relative shrink-0">
                    <summary
                      class="flex min-h-10 min-w-10 list-none items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
                    >
                      <Plus size={20} aria-hidden="true" />
                      <span class="sr-only">
                        {m.newSong()}, {m.newSetlist()}
                      </span>
                    </summary>
                    <div
                      class="absolute right-0 top-full z-20 mt-1 grid min-w-40 gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                    >
                      <a
                        class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        href={resolve("/lib/[library]/edit/[...path]", {
                          library: library.name,
                          path: "new",
                        })}
                      >
                        {m.newSong()}
                      </a>
                      <a
                        class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        href={resolve("/lib/[library]/setlist/[...path]", {
                          library: library.name,
                          path: "new",
                        })}
                      >
                        {m.newSetlist()}
                      </a>
                      <button
                        type="button"
                        class="flex min-h-10 items-center rounded-md px-3 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        onclick={(event) => {
                          event.currentTarget
                            .closest("details")
                            ?.removeAttribute("open");
                          triggerImportIntoLibrary(library.name);
                        }}
                      >
                        {m.importFiles()}
                      </button>
                    </div>
                  </details>
                {/if}
                {#if library.canManage}
                  <details class="relative shrink-0">
                    <summary
                      class="flex min-h-10 min-w-10 list-none items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
                    >
                      <EllipsisVertical size={19} aria-hidden="true" />
                      <span class="sr-only">
                        {m.libraryActions({ name: library.name })}
                      </span>
                    </summary>
                    <div
                      role="menu"
                      class="absolute right-0 top-full z-20 grid w-56 max-w-[calc(100vw-2rem)] gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        class="min-h-10 rounded-md px-3 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        onclick={(event) => {
                          event.currentTarget
                            .closest("details")
                            ?.removeAttribute("open");
                          openLibraryAccess(library);
                        }}
                      >
                        {m.access()}
                      </button>
                      {#if library.source === "managed" && canManageLibraries}
                        <button
                          type="button"
                          role="menuitem"
                          disabled={libraryActionBusy}
                          class="min-h-10 rounded-md px-3 text-left text-sm hover:bg-neutral-100 disabled:opacity-50 dark:hover:bg-neutral-800"
                          onclick={(event) => {
                            event.currentTarget
                              .closest("details")
                              ?.removeAttribute("open");
                            void changeLibraryVisibility(library);
                          }}
                        >
                          {library.public ? m.makePrivate() : m.makePublic()}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={libraryActionBusy}
                          class="min-h-10 rounded-md px-3 text-left text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:text-red-300 dark:hover:bg-red-950"
                          onclick={(event) => {
                            event.currentTarget
                              .closest("details")
                              ?.removeAttribute("open");
                            requestRemoveLibrary(library);
                          }}
                        >
                          {m.removeLibrary()}
                        </button>
                      {:else if library.source === "cli"}
                        <p class="px-3 py-2 text-xs text-neutral-500">
                          {m.configuredOnCommandLine()}
                        </p>
                      {/if}
                    </div>
                  </details>
                {/if}
              </div>
            </header>
          </section>
        {/each}
      {:else if !loading}
        <p
          class="rounded-lg border border-dashed border-neutral-300 p-4 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
        >
          {offline ? m.offlineSaved() : m.noLibraries()}
        </p>
      {/if}
    </div>
  </Drawer>
</div>

<GlobalSearch showTrigger={false} bind:open={globalSearchOpen} />

<Drawer
  open={addLibraryOpen}
  title={m.addLibrary()}
  onClose={() => (addLibraryOpen = false)}
>
  <form class="grid gap-4" onsubmit={createLibrary}>
    <label class="grid gap-1 text-sm">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.libraryName()}
      </span>
      <input
        bind:value={newLibraryName}
        name="name"
        required
        pattern={"[A-Za-z0-9][A-Za-z0-9_\\-]{0,62}"}
        title={m.invalidLibraryName()}
        autocomplete="off"
        class="min-h-11 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
    <label class="flex min-w-0 items-start gap-3 text-sm">
      <input
        type="checkbox"
        bind:checked={newLibraryPublic}
        class="mt-1 h-4 w-4 shrink-0 accent-brand-700"
      />
      <span class="min-w-0">{m.publicLibrary()}</span>
    </label>
    {#if libraryActionError}
      <p role="alert" class="text-sm text-red-700 dark:text-red-300">
        {libraryActionError}
      </p>
    {/if}
    <div class="flex justify-end gap-2">
      <Button
        variant="secondary"
        disabled={libraryActionBusy}
        onclick={() => (addLibraryOpen = false)}
      >
        {m.cancel()}
      </Button>
      <Button type="submit" disabled={libraryActionBusy}>
        {m.createLibrary()}
      </Button>
    </div>
  </form>
</Drawer>

{#if accessLibrary}
  <Drawer
    open={true}
    title={m.libraryAccess({ name: accessLibrary.name })}
    onClose={() => (accessLibrary = undefined)}
  >
    {#key accessLibrary.name}
      <LibraryAccess
        scope={`library:${accessLibrary.name}`}
        rights={libraryRightsForAccess(accessLibrary)}
        deviceId={apiConfig?.user?.id ?? apiConfig?.client?.id ?? ""}
        canManage={Boolean(
          accessLibrary.rights?.admin ||
          hasLibraryRight(
            apiConfig?.rights.libraries,
            accessLibrary.name,
            "admin",
          ) ||
          canManageLibraries,
        )}
      />
    {/key}
  </Drawer>
{/if}

{#if libraryToRemove}
  <Drawer
    open={true}
    title={m.removeLibrary()}
    onClose={() => (libraryToRemove = undefined)}
  >
    <div class="grid gap-4">
      <p class="text-sm text-neutral-700 dark:text-neutral-200">
        {m.confirmRemoveLibrary({ name: libraryToRemove.name })}
      </p>
      {#if libraryActionError}
        <p role="alert" class="text-sm text-red-700 dark:text-red-300">
          {libraryActionError}
        </p>
      {/if}
      <div class="flex justify-end gap-2">
        <Button
          variant="secondary"
          disabled={libraryActionBusy}
          onclick={() => (libraryToRemove = undefined)}
        >
          {m.cancel()}
        </Button>
        <Button
          variant="danger"
          disabled={libraryActionBusy}
          onclick={() => void removeLibrary()}
        >
          {m.removeLibrary()}
        </Button>
      </div>
    </div>
  </Drawer>
{/if}
