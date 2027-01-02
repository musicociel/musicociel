<script lang="ts">
  import NewSessionDialog from "#lib/ui/NewSessionDialog.svelte";
  import type { NewSessionRequest } from "#lib/session-links";
  import Menu from "@musicociel/ui/Menu.svelte";
  import {
    menuDangerItemClass,
    menuItemClass,
  } from "@musicociel/ui/menu-classes.js";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import {
    ClockAlert,
    EllipsisVertical,
    FileMusic,
    FilePlus,
    FileUp,
    FolderOpen,
    ListPlus,
    Lock,
    Play,
    Plus,
    RefreshCw,
  } from "@lucide/svelte";
  import {
    checkServerReachability,
    hasLibraryRight,
    loadApiConfig,
    loadLibraries,
    type ApiConfig,
    type LibraryHead,
  } from "#lib/api";
  import {
    LOCAL_FILE_ACCEPT,
    localRepositories,
    supportsDirectoryPicker,
    supportsOpenFilePicker,
    type LocalLibraryDescriptor,
    type OpenedLocalFile,
  } from "#lib/local-repositories";
  import {
    listLocalSessions,
    LOCAL_SESSIONS_STORAGE_KEY,
    type PersistedLocalSession,
  } from "#lib/local-sessions";
  import { BrowserPublicationStore } from "#lib/storage";
  import { labelValue } from "#lib/label-value";
  import { elevatedFetch } from "#lib/elevation";
  import * as m from "#lib/paraglide/messages.js";
  import { formatDateTime } from "#lib/format-date";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    globalSearchIndex,
    refreshGlobalSearchIndex,
    updateGlobalSearchLibraryName,
    type LibraryPreparationStatus,
  } from "#lib/global-search-index.svelte";
  import {
    canStartLocalSessions,
    canStartRemoteSessions,
  } from "#lib/session-availability";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Switch from "@musicociel/ui/Switch.svelte";
  import { buttonClass } from "@musicociel/ui/button-classes.js";
  import Alert from "@musicociel/ui/Alert.svelte";
  import Modal from "@musicociel/ui/Modal.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import CopyValue from "#lib/ui/CopyValue.svelte";
  import AuthLink from "#lib/ui/AuthLink.svelte";
  import RenameLibraryDialog from "#lib/ui/RenameLibraryDialog.svelte";
  import LibraryAvailabilitySwitch from "#lib/ui/LibraryAvailabilitySwitch.svelte";
  import { isLibraryEnabled } from "#lib/library-availability.svelte";
  import {
    automaticLibrarySyncEnabled,
    setAutomaticLibrarySync,
  } from "#lib/library-sync.svelte";

  let libraries = $state<LibraryHead[]>([]);
  let localLibraries = $state<LocalLibraryDescriptor[]>([]);
  let fileInput = $state<HTMLInputElement>();
  let folderInput = $state<HTMLInputElement>();
  let loading = $state(true);
  let error = $state("");
  let offline = $derived(connectivityState.server === "offline");
  let syncing = $state("");
  let apiConfig = $state<ApiConfig>();
  let addLibraryOpen = $state(false);
  let newLibraryName = $state("");
  let libraryActionBusy = $state(false);
  let libraryActionError = $state("");
  let libraryToRemove = $state<LibraryHead>();
  let libraryToRename = $state<LibraryHead>();
  let renameLibraryName = $state("");
  let libraryGitUrlTarget = $state<LibraryHead>();
  let localLibraryToRename = $state<LocalLibraryDescriptor>();
  let renameLocalLibraryName = $state("");
  let activeSessions = $state<
    Array<{
      id: string;
      title?: string;
      created: number | string;
      currentSong?: string;
      participants: number;
      roles: string[];
    }>
  >([]);
  let sessionRequest = $state<NewSessionRequest>();
  const libraryCreateActionClass = buttonClass(
    "secondary",
    "sm",
    "shrink-0 max-sm:gap-1 max-sm:px-2",
  );
  const canManageLibraries = $derived(
    Boolean(
      apiConfig?.features.account &&
      (apiConfig.superuser || apiConfig.roles.server.includes("admin")),
    ),
  );
  const canCreateLibraries = $derived(
    Boolean(
      apiConfig?.features.account &&
      (apiConfig.superuser ||
        apiConfig.roles.server.includes("createLibraries")),
    ),
  );

  function canEditLibrary(id: string): boolean {
    const library = libraries.find((item) => item.id === id);
    return Boolean(
      apiConfig?.superuser ||
      library?.rights?.editor ||
      hasLibraryRight(apiConfig?.roles.libraries, id, "editor"),
    );
  }

  function canManageLibrary(library: LibraryHead): boolean {
    return Boolean(
      canManageLibraries ||
      library.rights?.owner ||
      hasLibraryRight(apiConfig?.roles.libraries, library.id, "owner"),
    );
  }

  const canUseLocalFiles = $derived(apiConfig?.features.localFiles ?? true);
  const canUseBrowserLibraries = $derived(
    apiConfig?.features.browserLibraries ?? true,
  );
  const canUseLocalSessions = $derived(canStartLocalSessions(apiConfig));
  const canCreateRemoteSession = $derived(
    canStartRemoteSessions(apiConfig, connectivityState.server),
  );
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

  function localLibraryBadge(descriptor: LocalLibraryDescriptor): string {
    if (descriptor.kind === "indexeddb") return m.browserLibraryBadge();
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
  }

  async function openOpenedFilesResult(opened: OpenedLocalFile[]) {
    if (opened.length === 0) return;
    await refreshLocalLibraries();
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
      const descriptor = await localRepositories.openFolderSnapshot(files);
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
    await refreshLocalLibraries();
  }

  async function closeOpenedFiles() {
    localRepositories.clearOpenedFiles();
    await refreshLocalLibraries();
  }

  function canCreateInLocalLibrary(library: LocalLibraryDescriptor): boolean {
    return (
      library.canEdit &&
      !library.permissionNeeded &&
      library.kind !== "local-files"
    );
  }

  function libraryAccessHref(library: LibraryHead): string {
    return `/auth/access/${encodeURIComponent(`library:${library.id}`)}`;
  }

  function libraryGitUrl(library: LibraryHead): string {
    return `${page.url.origin}/git/${encodeURIComponent(library.id)}`;
  }

  let visibleLibraries = $derived(
    libraries.map((library) => {
      return {
        ...library,
        canEdit: canEditLibrary(library.id),
        canManage: canManageLibrary(library),
        enabled: isLibraryEnabled(library.id),
      };
    }),
  );

  const preparation = $derived(globalSearchIndex.preparation);

  function libraryPreparation(
    id: string,
  ): LibraryPreparationStatus | undefined {
    return globalSearchIndex.libraryStatuses[id];
  }

  function libraryPreparationLabel(id: string): string {
    const status = libraryPreparation(id);
    if (!status) return "";
    if (status.phase === "syncing") return m.syncing();
    if (status.phase === "indexing") return m.indexing();
    if (status.phase === "offline") return m.cached();
    if (status.phase === "error") return m.searchPreparationError();
    return "";
  }

  function libraryPreparationProgress(id: string): string {
    const status = libraryPreparation(id);
    if (
      !status ||
      (status.phase !== "syncing" && status.phase !== "indexing") ||
      status.done === undefined ||
      status.total === undefined
    )
      return "";
    return `${status.done}/${status.total}`;
  }

  function libraryOutdated(id: string): boolean {
    return Boolean(libraryPreparation(id)?.outdated);
  }

  function changeAutomaticLibrarySync(enabled: boolean) {
    setAutomaticLibrarySync(enabled);
    if (enabled) void refreshGlobalSearchIndex(undefined, false, true);
  }

  async function refresh() {
    loading = true;
    error = "";
    const syncErrors: string[] = [];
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
    if (accountError && !syncErrors.length)
      error = m.errorDetails({ message: accountError });
    syncing = "";
    loading = false;
  }

  async function syncSpecificLibrary(library: LibraryHead) {
    if (loading || syncing) return;
    syncing = library.id;
    error = "";
    try {
      await refreshGlobalSearchIndex(library.id, true, true);
    } catch (cause) {
      console.error(`Could not sync library "${library.name}"`, cause);
      const reachability = await checkServerReachability();
      connectivityState.server = reachability.reachable ? "online" : "offline";
      if (reachability.reachable) {
        error = m.syncFailed({
          message: labelValue(
            library.name,
            cause instanceof Error ? cause.message : String(cause),
          ),
        });
      }
    } finally {
      syncing = "";
    }
  }

  async function createLibrary(event: Event) {
    event.preventDefault();
    if (!canCreateLibraries || libraryActionBusy) return;
    libraryActionBusy = true;
    libraryActionError = "";
    try {
      const response = await elevatedFetch("/api/libraries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newLibraryName.trim(),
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
      await refresh();
    } catch {
      libraryActionError = m.libraryCreateFailed();
    } finally {
      libraryActionBusy = false;
    }
  }

  function requestRenameLibrary(library: LibraryHead) {
    if (
      library.source !== "managed" ||
      !canManageLibrary(library) ||
      libraryActionBusy
    )
      return;
    libraryActionError = "";
    renameLibraryName = library.name;
    libraryToRename = library;
  }

  async function renameLibrary(event: Event) {
    event.preventDefault();
    const library = libraryToRename;
    if (!library || libraryActionBusy) return;
    const name = renameLibraryName.trim();
    libraryActionBusy = true;
    libraryActionError = "";
    try {
      const response = await elevatedFetch(
        `/api/libraries/${encodeURIComponent(library.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        },
      );
      if (response.status === 409) {
        libraryActionError = m.libraryExists();
        return;
      }
      if (response.status === 400) {
        const result = (await response.json()) as { error?: string };
        libraryActionError =
          result.error === "invalid_name"
            ? m.invalidLibraryName()
            : m.libraryRenameFailed();
        return;
      }
      if (!response.ok) throw new Error("Could not rename library");
      libraryToRename = undefined;
      renameLibraryName = "";
      await refresh();
    } catch {
      libraryActionError = m.libraryRenameFailed();
    } finally {
      libraryActionBusy = false;
    }
  }

  function requestRenameLocalLibrary(library: LocalLibraryDescriptor) {
    libraryActionError = "";
    renameLocalLibraryName = library.name;
    localLibraryToRename = library;
  }

  async function renameLocalLibrary(event: Event) {
    event.preventDefault();
    const library = localLibraryToRename;
    const name = renameLocalLibraryName.trim();
    if (!library || !name) return;
    localRepositories.setDisplayName(library.id, name);
    updateGlobalSearchLibraryName(library.id, name);
    localLibraryToRename = undefined;
    renameLocalLibraryName = "";
    await refreshLocalLibraries();
  }

  function requestRemoveLibrary(library: LibraryHead) {
    if (
      !canManageLibrary(library) ||
      library.source !== "managed" ||
      libraryActionBusy
    )
      return;
    libraryActionError = "";
    libraryToRemove = library;
  }

  async function removeLibrary() {
    const library = libraryToRemove;
    if (!library || !canManageLibrary(library) || libraryActionBusy) return;
    libraryActionBusy = true;
    libraryActionError = "";
    try {
      const response = await elevatedFetch(
        `/api/libraries/${encodeURIComponent(library.id)}`,
        { method: "DELETE", headers: {} },
      );
      if (!response.ok) throw new Error("Could not remove library");
      const store = new BrowserPublicationStore(library.id);
      try {
        for (const path of await store.list()) await store.delete(path);
      } catch (cause) {
        console.warn(
          "Could not evict removed library from offline cache",
          cause,
        );
      } finally {
        await store.close().catch(() => undefined);
      }
      libraryToRemove = undefined;
      await refresh();
    } catch {
      libraryActionError = m.libraryRemoveFailed();
    } finally {
      libraryActionBusy = false;
    }
  }

  onMount(() => {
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
    };
  });
</script>

<svelte:head>
  <title>{m.appName()}</title>
</svelte:head>

<div
  class="flex min-h-full flex-col gap-3 px-3 py-3 max-sm:px-1.5 md:gap-4 md:px-4 md:py-4"
>
  <section
    class="rounded-xl border border-brand-200 bg-gradient-to-r from-white via-brand-50 to-indigo-50 px-3 py-2.5 shadow-sm dark:border-brand-900 dark:from-neutral-900 dark:via-brand-950/70 dark:to-indigo-950/70 sm:px-4"
    aria-labelledby="welcome-heading"
  >
    <div class="flex items-center gap-3">
      <div
        class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-800 max-sm:hidden dark:bg-brand-900 dark:text-brand-100"
      >
        <FileMusic size={22} strokeWidth={1.8} aria-hidden="true" />
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="welcome-heading" class="text-sm font-semibold tracking-tight">
            {m.homeWelcomeTitle()}
          </h2>
          <a
            class="text-xs font-semibold text-brand-800 hover:underline dark:text-brand-200"
            href={resolve("/about")}
          >
            {m.aboutMusicociel()}
          </a>
        </div>
        <p
          class="mt-0.5 max-w-4xl text-sm leading-5 text-neutral-700 dark:text-neutral-200"
        >
          {m.homeWelcomeDescription()}
        </p>
      </div>
    </div>
  </section>

  <div class="flex min-w-0 flex-wrap items-center gap-2">
    {#if canStartAnySession}
      <Button
        variant="secondary"
        size="sm"
        icon={Play}
        class="shrink-0"
        onclick={() => (sessionRequest = { local: false })}
      >
        {m.newSession()}
      </Button>
    {/if}
    <Button
      variant="secondary"
      size="sm"
      icon={RefreshCw}
      disabled={loading}
      class={`shrink-0 ${loading ? "[&_svg]:animate-spin" : ""}`}
      onclick={() => {
        void refreshGlobalSearchIndex(undefined, false, true);
        void refresh();
      }}
    >
      {m.sync()}
    </Button>
    <div
      class="flex min-h-9 shrink-0 items-center gap-1 rounded-lg border border-neutral-300 bg-white px-1.5 text-xs font-medium text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
      title={m.automaticLibrarySync()}
    >
      <Switch
        checked={automaticLibrarySyncEnabled()}
        ariaLabel={m.automaticLibrarySync()}
        class="min-h-8 min-w-8"
        onChange={changeAutomaticLibrarySync}
      />
      <span>{m.automaticLibrarySyncShort()}</span>
    </div>
    {#if canUseLocalFiles}
      <Button
        icon={FileUp}
        variant="secondary"
        size="sm"
        class="shrink-0"
        onclick={() => void triggerOpenFiles()}
      >
        {m.openLocalFile()}
      </Button>
      <Button
        icon={FolderOpen}
        variant="secondary"
        size="sm"
        class="shrink-0"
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
    {#if canCreateLibraries}
      <Button
        icon={Plus}
        variant="secondary"
        size="sm"
        class="shrink-0"
        ariaLabel={m.addLibrary()}
        onclick={() => {
          newLibraryName = "";
          libraryActionError = "";
          addLibraryOpen = true;
        }}
      >
        {m.addLibrary()}
      </Button>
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
  {#if error}<Alert variant="error">{error}</Alert>{/if}
  {#if libraryActionError && !addLibraryOpen && !libraryToRename}<Alert
      variant="error"
    >
      {libraryActionError}
    </Alert>{/if}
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

  <section class="min-w-0" aria-labelledby="libraries-heading">
    <div class="mb-2 flex min-h-6 items-center gap-3">
      <h2 id="libraries-heading" class="shrink-0 text-base font-semibold">
        {m.libraries()}
      </h2>
      <div class="flex min-w-0 flex-1 items-center gap-2" aria-live="polite">
        {#if preparation.active}
          <span class="shrink-0 text-xs text-neutral-600 dark:text-neutral-300">
            {#if preparation.total && !preparation.indeterminate}
              {m.preparingSearchProgress({
                done: preparation.done,
                total: preparation.total,
              })}
            {:else}
              {m.preparingSearch()}
            {/if}
          </span>
          {#if preparation.total && !preparation.indeterminate}
            <progress
              class="h-1.5 min-w-0 flex-1 accent-brand-700"
              value={preparation.done}
              max={preparation.total}
              aria-label={m.preparingSearch()}
            ></progress>
          {:else}
            <progress
              class="h-1.5 min-w-0 flex-1 accent-brand-700"
              aria-label={m.preparingSearch()}
            ></progress>
          {/if}
          {#if preparation.current}
            <span class="max-w-32 truncate text-xs text-neutral-500">
              {globalSearchIndex.libraryNames[preparation.current] ??
                preparation.current}
            </span>
          {/if}
        {/if}
      </div>
    </div>
    <div class="grid gap-3">
      {#each localLibraries as local (local.id)}
        <section
          aria-label={local.name}
          class="min-w-0 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:p-4"
        >
          <header class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h3
                class="min-w-0 truncate text-base font-semibold tracking-tight"
              >
                <a
                  class="hover:underline"
                  href={resolve("/lib/[library]/[...folder]", {
                    library: local.id,
                    folder: "",
                  })}
                >
                  {local.name}
                </a>
              </h3>
              <Badge>{localLibraryBadge(local)}</Badge>
              {#if !isLibraryEnabled(local.id)}
                <Badge>{m.disabledBadge()}</Badge>
              {/if}
              {#if libraryPreparationLabel(local.id)}
                <span
                  class="basis-full text-xs text-neutral-500 sm:basis-auto sm:shrink-0"
                >
                  {libraryPreparationLabel(local.id)}
                  {libraryPreparationProgress(local.id)}
                </span>
              {/if}
            </div>
            <div class="flex shrink-0 items-center gap-1">
              {#if canCreateInLocalLibrary(local)}
                <a
                  class={libraryCreateActionClass}
                  href={resolve("/lib/[library]/edit/[...path]", {
                    library: local.id,
                    path: "",
                  })}
                  aria-label={m.newSongInLibrary({ name: local.name })}
                  title={m.newSongInLibrary({ name: local.name })}
                >
                  <FilePlus size={18} aria-hidden="true" />
                  <span class="max-sm:hidden">{m.song()}</span>
                </a>
                <a
                  class={libraryCreateActionClass}
                  href={resolve("/lib/[library]/setlist/[...path]", {
                    library: local.id,
                    path: "",
                  })}
                  aria-label={m.newSetlistInLibrary({ name: local.name })}
                  title={m.newSetlistInLibrary({ name: local.name })}
                >
                  <ListPlus size={18} aria-hidden="true" />
                  <span class="max-sm:hidden">{m.setlist()}</span>
                </a>
              {/if}
              <LibraryAvailabilitySwitch id={local.id} name={local.name} />
              {#if local.permissionNeeded}
                <Button
                  variant="secondary"
                  onclick={() => void reconnectLocalFolder(local.id)}
                >
                  {m.reconnectFolder()}
                </Button>
              {/if}
              <Menu
                label={m.libraryActions({ name: local.name })}
                class="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
                panelClass="right-0 w-56 max-w-[calc(100vw-2rem)] gap-1 p-1"
                panelRole="menu"
              >
                {#snippet trigger()}
                  <EllipsisVertical size={19} aria-hidden="true" />
                {/snippet}
                {#if local.kind === "indexeddb"}
                  <button
                    type="button"
                    role="menuitem"
                    class={menuItemClass}
                    onclick={() => requestRenameLocalLibrary(local)}
                  >
                    {m.rename()}
                  </button>
                {/if}
                {#if local.kind === "fs-folder" || local.kind === "snapshot-folder"}
                  <button
                    type="button"
                    role="menuitem"
                    class={menuDangerItemClass}
                    onclick={() => void unmountLocalFolder(local.id)}
                  >
                    {m.unmountFolder()}
                  </button>
                {:else if local.kind === "local-files"}
                  <button
                    type="button"
                    role="menuitem"
                    class={menuDangerItemClass}
                    onclick={() => void closeOpenedFiles()}
                  >
                    {m.clearOpenedFiles()}
                  </button>
                {/if}
              </Menu>
            </div>
          </header>
        </section>
      {/each}
      {#each visibleLibraries as library (library.id)}
        <section
          aria-label={library.name}
          class="min-w-0 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:p-4"
        >
          <header class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h3
                class="min-w-0 truncate text-base font-semibold tracking-tight"
              >
                <a
                  class="hover:underline"
                  href={resolve("/lib/[library]/[...folder]", {
                    library: library.id,
                    folder: "",
                  })}
                >
                  {library.name}
                </a>
              </h3>
              {#if !library.public}
                <Lock
                  size={15}
                  class="shrink-0 text-neutral-500"
                  aria-hidden="true"
                />
                <span class="sr-only">{m.privateLibrary()}</span>
              {/if}
              {#if !library.enabled}
                <Badge>{m.disabledBadge()}</Badge>
              {/if}
              {#if libraryOutdated(library.id)}
                <span
                  role="img"
                  aria-label={m.libraryOutdated()}
                  title={m.libraryOutdated()}
                  class="shrink-0 text-amber-600 dark:text-amber-400"
                >
                  <ClockAlert size={15} aria-hidden="true" />
                </span>
              {/if}
              {#if libraryPreparationLabel(library.id)}
                <span
                  class="basis-full text-xs text-neutral-500 sm:basis-auto sm:shrink-0"
                >
                  {libraryPreparationLabel(library.id)}
                  {libraryPreparationProgress(library.id)}
                </span>
              {:else if syncing === library.id}
                <span class="basis-full text-xs text-neutral-500 sm:basis-auto">
                  {m.syncing()}
                </span>
              {/if}
            </div>
            <div class="flex shrink-0 items-center gap-1">
              {#if library.canEdit}
                <a
                  class={libraryCreateActionClass}
                  href={resolve("/lib/[library]/edit/[...path]", {
                    library: library.id,
                    path: "",
                  })}
                  aria-label={m.newSongInLibrary({ name: library.name })}
                  title={m.newSongInLibrary({ name: library.name })}
                >
                  <FilePlus size={18} aria-hidden="true" />
                  <span class="max-sm:hidden">{m.song()}</span>
                </a>
                <a
                  class={libraryCreateActionClass}
                  href={resolve("/lib/[library]/setlist/[...path]", {
                    library: library.id,
                    path: "",
                  })}
                  aria-label={m.newSetlistInLibrary({ name: library.name })}
                  title={m.newSetlistInLibrary({ name: library.name })}
                >
                  <ListPlus size={18} aria-hidden="true" />
                  <span class="max-sm:hidden">{m.setlist()}</span>
                </a>
              {/if}
              <LibraryAvailabilitySwitch id={library.id} name={library.name} />
              <Menu
                label={m.libraryActions({ name: library.name })}
                class="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
                panelClass="right-0 w-56 max-w-[calc(100vw-2rem)] gap-1 p-1"
                panelRole="menu"
              >
                {#snippet trigger()}
                  <EllipsisVertical size={19} aria-hidden="true" />
                {/snippet}

                {#if library.rights?.git_pull}
                  <button
                    type="button"
                    role="menuitem"
                    class={menuItemClass}
                    onclick={() => (libraryGitUrlTarget = library)}
                  >
                    {m.gitUrl()}
                  </button>
                {/if}
                <button
                  type="button"
                  role="menuitem"
                  disabled={loading || Boolean(syncing)}
                  class={menuItemClass}
                  onclick={() => void syncSpecificLibrary(library)}
                >
                  {m.syncLibrary()}
                </button>
                {#if library.canManage}
                  {#if library.source === "managed"}
                    <button
                      type="button"
                      role="menuitem"
                      disabled={libraryActionBusy}
                      class={menuItemClass}
                      onclick={() => requestRenameLibrary(library)}
                    >
                      {m.rename()}
                    </button>
                  {/if}
                  <AuthLink
                    role="menuitem"
                    class={menuItemClass}
                    href={libraryAccessHref(library)}
                  >
                    {m.manageAccess()}
                  </AuthLink>
                  {#if library.source === "managed"}
                    <button
                      type="button"
                      role="menuitem"
                      disabled={libraryActionBusy}
                      class={menuDangerItemClass}
                      onclick={() => requestRemoveLibrary(library)}
                    >
                      {m.remove()}
                    </button>
                  {/if}
                {/if}
              </Menu>
            </div>
          </header>
        </section>
      {/each}
      {#if !loading && !libraries.length}
        <p
          class="rounded-lg border border-dashed border-neutral-300 p-4 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
        >
          {offline ? m.offlineSaved() : m.noLibraries()}
        </p>
      {/if}
    </div>
  </section>
</div>

{#if addLibraryOpen}
  <Modal title={m.addLibrary()} onClose={() => (addLibraryOpen = false)}>
    <form class="grid gap-4" onsubmit={createLibrary}>
      <label class="grid gap-1 text-sm">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.libraryName()}
        </span>
        <input
          bind:value={newLibraryName}
          name="name"
          required
          pattern={"[A-Za-z0-9][A-Za-z0-9_-]{0,62}"}
          title={m.invalidLibraryName()}
          autocomplete="off"
          data-autofocus
          class={`${inputClass} w-full`}
        />
      </label>
      {#if libraryActionError}
        <Alert variant="error">{libraryActionError}</Alert>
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
  </Modal>
{/if}

{#if libraryGitUrlTarget}
  <Modal title={m.gitUrl()} onClose={() => (libraryGitUrlTarget = undefined)}>
    <CopyValue
      value={libraryGitUrl(libraryGitUrlTarget)}
      label={m.gitUrl()}
      copyLabel={m.copyGitUrl()}
    />
    <div class="flex justify-end">
      <Button
        variant="secondary"
        onclick={() => (libraryGitUrlTarget = undefined)}
      >
        {m.close()}
      </Button>
    </div>
  </Modal>
{/if}

{#if localLibraryToRename}
  <RenameLibraryDialog
    bind:name={renameLocalLibraryName}
    onSubmit={renameLocalLibrary}
    onClose={() => (localLibraryToRename = undefined)}
  />
{/if}

{#if libraryToRename}
  <RenameLibraryDialog
    bind:name={renameLibraryName}
    busy={libraryActionBusy}
    error={libraryActionError}
    pattern={"[A-Za-z0-9][A-Za-z0-9_-]{0,62}"}
    onSubmit={renameLibrary}
    onClose={() => (libraryToRename = undefined)}
  />
{/if}

{#if libraryToRemove}
  <ConfirmDialog
    cancelLabel={m.cancel()}
    title={m.removeLibrary()}
    message={m.confirmRemoveLibrary({ name: libraryToRemove.name })}
    confirmLabel={m.removeLibrary()}
    busy={libraryActionBusy}
    error={libraryActionError}
    onConfirm={() => void removeLibrary()}
    onCancel={() => (libraryToRemove = undefined)}
  />
{/if}

{#if sessionRequest}
  <NewSessionDialog
    request={sessionRequest}
    canStartRemote={canCreateRemoteSession}
    canStartLocal={canUseLocalSessions}
    onClose={() => (sessionRequest = undefined)}
  />
{/if}
