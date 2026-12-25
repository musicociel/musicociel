<script lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  import { getContext, onMount } from "svelte";
  import {
    EllipsisVertical,
    Lock,
    Play,
    Plus,
    RefreshCw,
    Search,
  } from "@lucide/svelte";
  import {
    authHeaders,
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
    syncLibraryPublication,
    type CachedLibrary,
  } from "#lib/library";
  import { searchSongs } from "#lib/search";
  import { IndexedDbPublicationStore } from "#lib/storage";
  import { labelValue } from "#lib/label-value";
  import * as m from "#lib/paraglide/messages.js";
  import { connectivityState } from "#lib/connectivity.svelte";
  import { isLoopbackHostname, usableServerUrls } from "#lib/session-links";
  import { APP_HEADER_CONTEXT, type AppHeaderContext } from "#lib/app-header";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Drawer from "#lib/ui/Drawer.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import LibraryAccess from "#lib/ui/LibraryAccess.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import StatusOverlay from "#lib/ui/StatusOverlay.svelte";

  const appHeader = getContext<AppHeaderContext>(APP_HEADER_CONTEXT);
  let libraries = $state<LibraryHead[]>([]);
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
  let serverBaseUrl = $state("");
  let globalSearchOpen = $state(false);
  let activeSessions = $state<
    Array<{
      id: string;
      title: string;
      currentSong?: string;
      participants: number;
      rights: string[];
    }>
  >([]);
  let searchInput = $state<HTMLInputElement>();
  const stores = new SvelteMap<string, IndexedDbPublicationStore>();
  const canCreateSession = $derived(
    Boolean(
      apiConfig?.superuser ||
      apiConfig?.rights.server.includes("createSessions"),
    ),
  );
  const canManageLibraries = $derived(
    Boolean(apiConfig?.superuser || apiConfig?.rights.server.includes("admin")),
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

  function storeFor(name: string): IndexedDbPublicationStore {
    let store = stores.get(name);
    if (!store) {
      store = new IndexedDbPublicationStore(name);
      stores.set(name, store);
    }
    return store;
  }

  function contentFor(name: string): CachedLibrary {
    return cachedLibraryFor(contents, name);
  }

  let visibleLibraries = $derived(
    libraries.map((library) => {
      const content = contentFor(library.name);
      return {
        ...library,
        canEdit: canEditLibrary(library.name),
        canManage: canManageLibrary(library),
        content,
        visibleSongs: searchSongs(content.songs, query),
      };
    }),
  );

  function songHref(library: string, path: string): string {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    return `/lib/${encodeURIComponent(library)}/song/${encoded}`;
  }

  function setlistHref(library: string, path: string): string {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    return `/lib/${encodeURIComponent(library)}/setlist/${encoded}`;
  }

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
    try {
      const response = await fetch("/api/sessions", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      activeSessions = (await response.json()) as typeof activeSessions;
    } catch (cause) {
      console.error("Could not load active sessions", cause);
      activeSessions = [];
    }
    const libraryResult = await loadLibraries();
    libraries = libraryResult.libraries;
    connectivityState.server = libraryResult.reachable ? "online" : "offline";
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
      if (libraryResult.error)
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

  function startFromSetlist(library: string, setlist: string) {
    const query = new URLSearchParams({ library, setlist });
    location.href = `/session/new?${query}`;
  }

  async function findServerBaseUrl(): Promise<string> {
    try {
      const response = await fetch("/server.json", { cache: "no-store" });
      if (!response.ok) return location.origin;
      const info = (await response.json()) as { urls?: unknown };
      const urls = usableServerUrls(info.urls);
      return (
        urls.find((url) => !isLoopbackHostname(new URL(url).hostname)) ??
        urls[0] ??
        location.origin
      );
    } catch {
      return location.origin;
    }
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
    if (!serverBaseUrl)
      void findServerBaseUrl().then((url) => (serverBaseUrl = url));
  }

  onMount(() => {
    appHeader.setActions([
      {
        icon: Search,
        label: m.search(),
        iconOnly: true,
        onclick: () => (globalSearchOpen = true),
      },
    ]);
    if (window.matchMedia("(min-width: 768px)").matches)
      requestAnimationFrame(() => searchInput?.focus());
    void refresh();
    void findServerBaseUrl().then((url) => (serverBaseUrl = url));
    return () => {
      appHeader.setActions();
      for (const store of stores.values()) void store.close();
    };
  });
</script>

<svelte:head>
  <title>{m.home()} · {m.appName()}</title>
</svelte:head>

<div class="flex min-h-full flex-col gap-3 px-3 py-3 md:gap-4 md:px-4 md:py-4">
  <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
    <label class="relative min-w-0 flex-1">
      <span class="sr-only">{m.search()}</span>
      <Search
        size={18}
        class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500"
        aria-hidden="true"
      />
      <input
        bind:this={searchInput}
        bind:value={query}
        aria-label={m.search()}
        placeholder={m.searchSongsShort()}
        class="min-h-11 w-full rounded-lg border border-neutral-200 bg-white pl-10 pr-3 text-sm shadow-sm placeholder:text-neutral-500 focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder:text-neutral-400"
      />
    </label>
    <div
      class="flex w-full min-w-0 flex-wrap items-center justify-start gap-1 sm:w-auto"
    >
      {#if canCreateSession}
        <a
          href="/session/new"
          aria-label={m.newSession()}
          title={m.newSession()}
          class="inline-flex min-h-11 items-center gap-2 rounded-lg bg-brand-700 px-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
        >
          <Play size={17} fill="currentColor" aria-hidden="true" />
          <span class="sm:hidden">{m.sessionShort()}</span>
          <span class="hidden sm:inline">{m.newSession()}</span>
        </a>
      {/if}
      {#if canManageLibraries}
        <Button
          icon={Plus}
          variant="secondary"
          ariaLabel={m.addLibrary()}
          title={m.addLibrary()}
          onclick={() => {
            newLibraryName = "";
            newLibraryPublic = false;
            libraryActionError = "";
            addLibraryOpen = true;
          }}
          class="shrink-0"
        >
          {m.addLibrary()}
        </Button>
      {/if}
      <IconButton
        icon={RefreshCw}
        label={m.sync()}
        disabled={loading}
        class={loading ? "[&_svg]:animate-spin" : ""}
        onclick={refresh}
      />
    </div>
  </div>

  <div class="relative min-w-0">
    {#if libraries.length || activeSessions.length}
      <StatusOverlay
        {loading}
        status={offline ? `${m.offline()} · ${m.offlineSaved()}` : ""}
        error={error || libraryActionError}
      />
    {:else}
      {#if offline}
        <p
          class="flex flex-wrap items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300"
          role="status"
        >
          <Badge variant="danger">{m.offline()}</Badge>
          <span>{m.offlineSaved()}</span>
        </p>
      {/if}
      {#if error || libraryActionError}
        <p
          class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
          role="alert"
        >
          {error || libraryActionError}
        </p>
      {/if}
    {/if}

    {#if activeSessions.length}
      <section
        class="min-w-0 rounded-lg border border-brand-200 bg-brand-50 p-3 dark:border-brand-900 dark:bg-brand-950 md:p-4"
        aria-labelledby="live-sessions-heading"
      >
        <header class="mb-2 flex items-center justify-between gap-3">
          <h2 id="live-sessions-heading" class="text-base font-semibold">
            {m.liveSessions()}
          </h2>
          <Badge variant="brand">{activeSessions.length}</Badge>
        </header>
        <ul class="grid gap-1">
          {#each activeSessions as session (session.id)}
            <li>
              <a
                href={`/session/${encodeURIComponent(session.id)}`}
                class="flex min-h-12 min-w-0 items-center justify-between gap-3 rounded-lg px-3 py-2 hover:bg-white/70 dark:hover:bg-neutral-900"
              >
                <span class="min-w-0">
                  <span class="block truncate text-sm font-semibold">
                    {session.title}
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
                  <Badge>{session.participants}</Badge>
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

    <div class="grid gap-3">
      {#if visibleLibraries.length}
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
                <span
                  class="flex h-4 w-4 shrink-0 items-center justify-center"
                  role={syncing === library.name ? "status" : undefined}
                  aria-label={syncing === library.name
                    ? m.syncing()
                    : undefined}
                >
                  {#if syncing === library.name}
                    <RefreshCw
                      size={14}
                      class="animate-spin"
                      aria-hidden="true"
                    />
                  {/if}
                </span>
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
                        href={`/lib/${encodeURIComponent(library.name)}/edit/new`}
                      >
                        {m.newSong()}
                      </a>
                      <a
                        class="flex min-h-10 items-center rounded-md px-3 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        href={`/lib/${encodeURIComponent(library.name)}/setlist/new`}
                      >
                        {m.newSetlist()}
                      </a>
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

            {#if library.visibleSongs.length}
              <div class="grid gap-1 lg:grid-cols-2">
                {#each library.visibleSongs as song (song.path)}
                  <a
                    class="group flex min-h-12 min-w-0 items-center justify-between gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-neutral-50 active:bg-neutral-100 dark:hover:bg-neutral-800 dark:active:bg-neutral-700"
                    href={songHref(library.name, song.path)}
                  >
                    <span class="min-w-0">
                      <span
                        class="block break-words text-sm font-semibold leading-5 group-hover:text-brand-800 dark:group-hover:text-brand-200"
                      >
                        {song.title}
                      </span>
                      {#if song.artist}
                        <span
                          class="block truncate text-xs text-neutral-500 dark:text-neutral-400"
                        >
                          {song.artist}
                        </span>
                      {/if}
                    </span>
                    {#if song.key}
                      <Badge variant="brand">{song.key}</Badge>
                    {/if}
                  </a>
                {/each}
              </div>
            {:else}
              <p
                class="rounded-lg bg-neutral-50 px-3 py-3 text-sm text-neutral-500 dark:bg-neutral-800/60 dark:text-neutral-400"
              >
                {query ? m.emptySearch() : m.emptyLibrary()}
              </p>
            {/if}

            {#if library.content.setlists.length || library.canEdit}
              <section
                class="mt-4 border-t border-neutral-200 pt-3 dark:border-neutral-800"
              >
                <h3
                  class="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
                >
                  {m.setlists()}
                </h3>
                {#if library.content.setlists.length}
                  <ul
                    class="divide-y divide-neutral-100 dark:divide-neutral-800"
                  >
                    {#each library.content.setlists as setlist (setlist.path)}
                      <li
                        class="flex min-h-12 items-center justify-between gap-3 py-1"
                      >
                        <a
                          class="min-w-0 break-words py-2 text-sm font-medium hover:text-brand-800 dark:hover:text-brand-200"
                          href={setlistHref(library.name, setlist.path)}
                        >
                          {setlist.title}
                        </a>
                        {#if canCreateSession}
                          <button
                            aria-label={m.startFromSetlist()}
                            title={m.startFromSetlist()}
                            class="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-brand-200 dark:hover:bg-neutral-800"
                            onclick={() =>
                              startFromSetlist(library.name, setlist.path)}
                          >
                            <Play
                              size={16}
                              fill="currentColor"
                              aria-hidden="true"
                            />
                            <span class="hidden sm:inline">
                              {m.startFromSetlist()}
                            </span>
                          </button>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                {:else}
                  <p class="text-sm text-neutral-500 dark:text-neutral-400">
                    {m.emptySetlists()}
                  </p>
                {/if}
              </section>
            {/if}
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
  </div>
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
        deviceId={apiConfig?.device?.id ?? ""}
        {serverBaseUrl}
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
