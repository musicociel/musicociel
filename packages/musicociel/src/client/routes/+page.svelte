<script lang="ts">
  import NewSessionDialog from "#lib/ui/NewSessionDialog.svelte";
  import type { NewSessionRequest } from "#lib/session-links";
  import Menu from "@musicociel/ui/Menu.svelte";
  import { menuItemClass } from "@musicociel/ui/menu-classes.js";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import { resolve } from "$app/paths";
  import { goto } from "$app/navigation";
  import { classifyMusicociel } from "../../core/index.js";
  import { SvelteMap, SvelteSet } from "svelte/reactivity";
  import { onMount } from "svelte";
  import {
    EllipsisVertical,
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
    browserFetch,
    checkServerReachability,
    hasLibraryRight,
    loadApiConfig,
    loadLibraries,
    type ApiConfig,
    type LibraryHead,
  } from "#lib/api";
  import { syncLibraryPublication } from "#lib/library";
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
  import * as m from "#lib/paraglide/messages.js";
  import { formatDateTime } from "#lib/format-date";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    canStartLocalSessions,
    canStartRemoteSessions,
  } from "#lib/session-availability";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Drawer from "@musicociel/ui/Drawer.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  let libraries = $state<LibraryHead[]>([]);
  let localLibraries = $state<LocalLibraryDescriptor[]>([]);
  let fileInput = $state<HTMLInputElement>();
  let folderInput = $state<HTMLInputElement>();
  const filledLocalLibraries = new SvelteSet<string>();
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
  let libraryToRemove = $state<LibraryHead>();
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
  let sessionRequest = $state<NewSessionRequest>();
  const actionClass =
    "inline-flex min-h-10 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 font-medium shadow-sm hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:bg-neutral-800";
  const stores = new SvelteMap<string, BrowserPublicationStore>();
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

  function storeFor(name: string): BrowserPublicationStore {
    let store = stores.get(name);
    if (!store) {
      store = new BrowserPublicationStore(name);
      stores.set(name, store);
    }
    return store;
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
      if (descriptor.permissionNeeded) continue;
      try {
        if ((await descriptor.backend.list()).length)
          filledLocalLibraries.add(descriptor.id);
        else filledLocalLibraries.delete(descriptor.id);
      } catch (cause) {
        console.error(
          `Could not scan local library "${descriptor.name}"`,
          cause,
        );
      }
    }
  }

  async function openOpenedFilesResult(opened: OpenedLocalFile[]) {
    if (opened.length === 0) return;
    await refreshLocalLibraries();
    if (opened.length === 1) {
      const target = opened[0]!;
      if (target.path.toLowerCase().endsWith(".musicociel")) {
        // Route by content: arrangements open as songs, setlists as setlists.
        const backend = localRepositories.get(target.library);
        const text = backend
          ? await backend.readText(target.path).catch(() => "")
          : "";
        if (text && classifyMusicociel(text) === "setlist") {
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
    await refreshLocalLibraries();
  }

  async function closeOpenedFiles() {
    localRepositories.clearOpenedFiles();
    await refreshLocalLibraries();
  }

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
        )
          return filledLocalLibraries.has(library.id);
        return true;
      })
      .map((library) => ({ id: library.id, label: library.name })),
  ]);
  let visibleLibraries = $derived(
    libraries.map((library) => {
      return {
        ...library,
        canEdit: canEditLibrary(library.name),
        canManage: canManageLibrary(library),
      };
    }),
  );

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

  function askSessionName(event: MouseEvent, local: boolean) {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    sessionRequest = { local };
  }

  async function createLibrary(event: Event) {
    event.preventDefault();
    if (!canManageLibraries || libraryActionBusy) return;
    libraryActionBusy = true;
    libraryActionError = "";
    try {
      const response = await fetch("/api/libraries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
          headers: { "Content-Type": "application/json" },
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
        { method: "DELETE", headers: {} },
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
      libraryToRemove = undefined;
      await refresh();
    } catch {
      libraryActionError = m.libraryRemoveFailed();
    } finally {
      libraryActionBusy = false;
    }
  }

  function openLibraryAccess(library: LibraryHead) {
    window.location.assign(
      `/auth/access?scope=${encodeURIComponent(`library:${library.name}`)}`,
    );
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
  <div class="flex min-w-0 flex-wrap items-center gap-2">
    {#if editableLibraries.length === 1}
      <a
        class={actionClass}
        href={resolve("/lib/[library]/edit/[...path]", {
          library: editableLibraries[0]!.id,
          path: "new",
        })}
      >
        <FilePlus size={18} aria-hidden="true" />
        {m.newSong()}
      </a>
    {:else if editableLibraries.length > 1}
      <Menu
        label={m.newSong()}
        class={actionClass}
        panelClass="left-0 min-w-44 gap-1 p-1"
      >
        {#snippet trigger()}
          <FilePlus size={18} aria-hidden="true" />
          {m.newSong()}
        {/snippet}

        {#each editableLibraries as library (library.id)}
          <a
            class={menuItemClass}
            href={resolve("/lib/[library]/edit/[...path]", {
              library: library.id,
              path: "new",
            })}
          >
            {library.label}
          </a>
        {/each}
      </Menu>
    {/if}
    {#if editableLibraries.length === 1}
      <a
        class={actionClass}
        href={resolve("/lib/[library]/setlist/[...path]", {
          library: editableLibraries[0]!.id,
          path: "new",
        })}
      >
        <ListPlus size={18} aria-hidden="true" />
        {m.newSetlist()}
      </a>
    {:else if editableLibraries.length > 1}
      <Menu
        label={m.newSetlist()}
        class={actionClass}
        panelClass="left-0 min-w-44 gap-1 p-1"
      >
        {#snippet trigger()}
          <ListPlus size={18} aria-hidden="true" />
          {m.newSetlist()}
        {/snippet}

        {#each editableLibraries as library (library.id)}
          <a
            class={menuItemClass}
            href={resolve("/lib/[library]/setlist/[...path]", {
              library: library.id,
              path: "new",
            })}
          >
            {library.label}
          </a>
        {/each}
      </Menu>
    {/if}
    {#if canCreateRemoteSession && canUseLocalSessions}
      <Menu
        label={m.newSession()}
        class={actionClass}
        panelClass="left-0 min-w-44 gap-1 p-1"
      >
        {#snippet trigger()}
          <Play size={16} fill="currentColor" aria-hidden="true" />
          {m.newSession()}
        {/snippet}

        <a
          class={menuItemClass}
          href={resolve("/session/[room]", { room: "new" })}
          onclick={(event) => askSessionName(event, false)}
        >
          {m.remoteSession()}
        </a>
        <a
          class={menuItemClass}
          href={resolve("/session/[room]", { room: "local:new" })}
          onclick={(event) => askSessionName(event, true)}
        >
          {m.localSession()}
        </a>
      </Menu>
    {:else if canStartAnySession}
      <a
        class={actionClass}
        href={resolve("/session/[room]", {
          room: canCreateRemoteSession ? "new" : "local:new",
        })}
        onclick={(event) => askSessionName(event, !canCreateRemoteSession)}
      >
        <Play size={16} fill="currentColor" aria-hidden="true" />
        {m.newSession()}
      </a>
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

  <section class="min-w-0" aria-labelledby="libraries-heading">
    <h2 id="libraries-heading" class="mb-2 text-base font-semibold">
      {m.libraries()}
    </h2>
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
    <div class="grid gap-3">
      {#each localLibraries as local (local.id)}
        <section
          class="min-w-0 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:p-4"
        >
          <header class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2">
              <h3 class="truncate text-base font-semibold tracking-tight">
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
          <header class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2">
              <h3 class="truncate text-base font-semibold tracking-tight">
                <a
                  class="hover:underline"
                  href={resolve("/lib/[library]/[...folder]", {
                    library: library.name,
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
              {#if syncing === library.name}
                <span class="text-xs text-neutral-500">{m.syncing()}</span>
              {/if}
            </div>
            <div class="flex shrink-0 items-center gap-1">
              {#if library.canManage}
                <Menu
                  label={m.libraryActions({ name: library.name })}
                  class="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
                  panelClass="right-0 w-56 max-w-[calc(100vw-2rem)] gap-1 p-1"
                  panelRole="menu"
                >
                  {#snippet trigger()}
                    <EllipsisVertical size={19} aria-hidden="true" />
                  {/snippet}

                  <button
                    type="button"
                    role="menuitem"
                    class="min-h-10 rounded-md px-3 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    onclick={() => openLibraryAccess(library)}
                  >
                    {m.access()}
                  </button>
                  {#if library.source === "managed" && canManageLibraries}
                    <button
                      type="button"
                      role="menuitem"
                      disabled={libraryActionBusy}
                      class="min-h-10 rounded-md px-3 text-left text-sm hover:bg-neutral-100 disabled:opacity-50 dark:hover:bg-neutral-800"
                      onclick={() => void changeLibraryVisibility(library)}
                    >
                      {library.public ? m.makePrivate() : m.makePublic()}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={libraryActionBusy}
                      class="min-h-10 rounded-md px-3 text-left text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:text-red-300 dark:hover:bg-red-950"
                      onclick={() => requestRemoveLibrary(library)}
                    >
                      {m.removeLibrary()}
                    </button>
                  {:else if library.source === "cli"}
                    <p class="px-3 py-2 text-xs text-neutral-500">
                      {m.configuredOnCommandLine()}
                    </p>
                  {/if}
                </Menu>
              {/if}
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

<Drawer
  closeLabel={m.close()}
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
