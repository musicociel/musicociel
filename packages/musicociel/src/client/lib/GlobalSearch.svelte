<script lang="ts">
  import { afterNavigate } from "$app/navigation";
  import { onMount } from "svelte";
  import { ListPlus, Play, Search, X } from "@lucide/svelte";
  import { getLibraries, browserFetch } from "#lib/api";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    addToCurrentSession,
    currentSessionStore,
    type CurrentSessionRecord,
  } from "#lib/current-session";
  import { readLibraryCache, syncLibraryPublication } from "#lib/library";
  import {
    extractGlobalSearchSong,
    globalSearchQueryMatchesLyrics,
    globalSearchResultPage,
    GLOBAL_SEARCH_PAGE_SIZE,
    nextGlobalSearchResultLimit,
    searchGlobalSongs,
  } from "#lib/global-search";
  import { globalSearchQuery } from "#lib/global-search-state";
  import { IndexedDbPublicationStore } from "#lib/storage";
  import * as m from "#lib/paraglide/messages.js";
  import Button from "#lib/ui/Button.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import type { GlobalSearchSong } from "#lib/global-search";

  interface Props {
    showTrigger?: boolean;
    open?: boolean;
    canAddToPlan?: boolean;
    canSetSong?: boolean;
    makeCurrentDisabled?: boolean;
    onAddToPlan?: (song: GlobalSearchSong) => void | Promise<void>;
    onAddAndMakeCurrent?: (song: GlobalSearchSong) => void | Promise<void>;
    onOpenSong?: (song: GlobalSearchSong) => void;
  }

  let {
    showTrigger = true,
    open = $bindable(false),
    canAddToPlan = false,
    canSetSong = false,
    makeCurrentDisabled = false,
    onAddToPlan,
    onAddAndMakeCurrent,
    onOpenSong,
  }: Props = $props();
  afterNavigate(() => {
    open = false;
  });
  let loading = $state(false);
  let error = $state("");
  let searchInput = $state<HTMLInputElement>();
  let addingKey = $state("");
  let currentSession = $state<CurrentSessionRecord | null>(null);
  let songs = $state<GlobalSearchSong[]>([]);
  let debouncedQuery = $state("");
  let resultLimit = $state(GLOBAL_SEARCH_PAGE_SIZE);
  let indexGeneration = 0;
  const results = $derived(searchGlobalSongs(songs, debouncedQuery));
  const visibleResults = $derived(globalSearchResultPage(results, resultLimit));
  const actionCanAddToPlan = $derived(
    onAddToPlan
      ? canAddToPlan
      : currentSession?.rights.includes("editPlan") === true,
  );
  const actionCanSetSong = $derived(
    onAddToPlan
      ? canSetSong
      : currentSession?.rights.includes("setSong") === true,
  );
  const canAddAndMakeCurrent = $derived(actionCanAddToPlan && actionCanSetSong);
  const externalOffline = $derived(
    !onAddToPlan &&
      (connectivityState.server === "offline" ||
        (typeof navigator !== "undefined" && !navigator.onLine)),
  );

  $effect(() => {
    const currentQuery = $globalSearchQuery;
    resultLimit = GLOBAL_SEARCH_PAGE_SIZE;
    const timeout = setTimeout(() => {
      debouncedQuery = currentQuery;
    }, 100);
    return () => clearTimeout(timeout);
  });

  async function loadIndex() {
    const generation = ++indexGeneration;
    loading = true;
    error = "";
    const loaded: GlobalSearchSong[] = [];
    let cacheUnavailable = false;
    try {
      const libraries = await getLibraries();
      await Promise.all(
        libraries.map(async (library) => {
          const store = new IndexedDbPublicationStore(library.name);
          try {
            await syncLibraryPublication(
              library,
              store,
              location.origin,
              browserFetch,
            ).catch(() => undefined);
            const cached = await readLibraryCache(store);
            await Promise.all(
              cached.songs.map(async (item) => {
                const file = await store.get(item.path);
                if (!file?.version) {
                  cacheUnavailable = true;
                  return;
                }
                try {
                  loaded.push(
                    extractGlobalSearchSong(
                      library.name,
                      item.path,
                      file.version,
                      new TextDecoder().decode(file.bytes),
                      file.bytes,
                    ),
                  );
                } catch {
                  return;
                }
              }),
            );
          } catch {
            cacheUnavailable = true;
          } finally {
            await store.close().catch(() => {});
          }
        }),
      );
      if (generation !== indexGeneration) return;
      songs = loaded;
      if (cacheUnavailable) error = m.searchCacheUnavailable();
    } catch {
      if (generation !== indexGeneration) return;
      songs = loaded;
      error = m.searchCacheUnavailable();
    } finally {
      if (generation === indexGeneration) loading = false;
    }
  }

  $effect(() => {
    if (open) void loadIndex();
  });

  async function addSong(
    song: GlobalSearchSong,
    makeCurrent: boolean,
  ): Promise<void> {
    const action = makeCurrent ? onAddAndMakeCurrent : onAddToPlan;
    if (!action && !currentSession) return;
    addingKey = `${song.library}\0${song.path}`;
    try {
      if (action) await action(song);
      else
        await addToCurrentSession(
          { library: song.library, path: song.path, commit: song.commit },
          makeCurrent,
        );
      open = false;
    } catch (cause) {
      if (action) throw cause;
    } finally {
      addingKey = "";
    }
  }

  function songHref(song: GlobalSearchSong): string {
    const path = song.path.split("/").map(encodeURIComponent).join("/");
    return `/lib/${encodeURIComponent(song.library)}/song/${path}`;
  }

  let dialogElement = $state<HTMLElement>();
  let wasOpen = false;
  let returnFocusTarget: HTMLElement | undefined;

  function trapFocus(event: KeyboardEvent) {
    if (event.key !== "Tab" || !dialogElement) return;
    const focusable = Array.from(
      dialogElement.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) {
      event.preventDefault();
      return;
    }
    if (
      (event.shiftKey &&
        (document.activeElement === first ||
          !dialogElement.contains(document.activeElement))) ||
      (!event.shiftKey && !dialogElement.contains(document.activeElement))
    ) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  onMount(() => {
    const unsubscribeCurrentSession = currentSessionStore.subscribe((value) => {
      currentSession = value;
    });
    function handleShortcut(event: KeyboardEvent) {
      const target = event.target;
      const editing =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.matches("input, textarea, select, [role='textbox']"));
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        open = true;
        return;
      }
      if (event.key === "/" && !editing) {
        event.preventDefault();
        open = true;
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        open = false;
      }
    }
    window.addEventListener("keydown", handleShortcut, { capture: true });
    return () => {
      unsubscribeCurrentSession();
      window.removeEventListener("keydown", handleShortcut, { capture: true });
    };
  });

  $effect(() => {
    if (open) {
      if (!wasOpen) {
        wasOpen = true;
        const active = document.activeElement;
        returnFocusTarget =
          active instanceof HTMLElement && active !== document.body
            ? active
            : undefined;
      }
      requestAnimationFrame(() => searchInput?.focus());
    } else if (wasOpen) {
      wasOpen = false;
      const target = returnFocusTarget;
      returnFocusTarget = undefined;
      requestAnimationFrame(() => {
        if (target?.isConnected) target.focus();
      });
    }
  });
</script>

<svelte:window onkeydown={trapFocus} />

{#if showTrigger}
  <IconButton icon={Search} label={m.search()} onclick={() => (open = true)} />
{/if}

{#if open}
  <div
    bind:this={dialogElement}
    class="fixed inset-0 z-[100] flex min-h-0 flex-col bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
    role="dialog"
    aria-modal="true"
    aria-label={m.search()}
  >
    <header
      class="flex shrink-0 items-center gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800"
    >
      <IconButton icon={X} label={m.close()} onclick={() => (open = false)} />
      <input
        bind:this={searchInput}
        bind:value={$globalSearchQuery}
        class="min-h-11 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-3 text-base outline-none focus:border-brand-500 dark:border-neutral-700 dark:bg-neutral-900"
        type="search"
        placeholder={m.searchPlaceholder()}
        aria-label={m.searchPlaceholder()}
        autocomplete="off"
      />
    </header>
    {#if error}
      <p class="shrink-0 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
        {error}
      </p>
    {/if}
    {#if loading}
      <p class="shrink-0 px-4 py-3 text-sm text-neutral-500" role="status">
        {m.loading()}
      </p>
    {/if}
    <div
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[env(safe-area-inset-bottom)]"
      onscroll={() => searchInput?.blur()}
    >
      {#if !loading && $globalSearchQuery.trim() && results.length === 0}
        <p class="px-2 py-6 text-center text-sm text-neutral-500">
          {m.noSongsFound()}
        </p>
      {/if}
      <ul class="divide-y divide-neutral-200 py-1 dark:divide-neutral-800">
        {#each visibleResults as song (`${song.library}\0${song.path}`)}
          <li class="flex min-w-0 items-center gap-2 py-1.5">
            <a
              class="min-w-0 flex-1"
              href={songHref(song)}
              onclick={() => {
                open = false;
                onOpenSong?.(song);
              }}
            >
              <span class="block truncate text-base font-semibold leading-5">
                {song.title}
              </span>
              <span
                class="block truncate text-[11px] leading-4 text-neutral-500 dark:text-neutral-400"
              >
                {[
                  song.artist,
                  song.key,
                  `${song.library} · ${song.path}`,
                  globalSearchQueryMatchesLyrics(song, debouncedQuery)
                    ? song.firstLyricLine
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </a>
            {#if actionCanAddToPlan && (onAddToPlan !== undefined || currentSession !== null)}
              <div class="flex shrink-0 items-center gap-1">
                <IconButton
                  icon={ListPlus}
                  label={m.addToPlan()}
                  title={externalOffline
                    ? m.currentSessionOffline()
                    : m.addToPlan()}
                  class="h-8 min-h-8 w-8 min-w-8"
                  disabled={addingKey !== "" || externalOffline}
                  onclick={() => void addSong(song, false)}
                />
                {#if canAddAndMakeCurrent && (onAddAndMakeCurrent !== undefined || currentSession !== null)}
                  <IconButton
                    icon={Play}
                    label={m.addAndMakeCurrent()}
                    title={externalOffline
                      ? m.currentSessionOffline()
                      : makeCurrentDisabled
                        ? m.reconnectToMakeCurrent()
                        : m.addAndMakeCurrent()}
                    class="h-8 min-h-8 w-8 min-w-8"
                    disabled={addingKey !== "" ||
                      makeCurrentDisabled ||
                      externalOffline}
                    onclick={() => void addSong(song, true)}
                  />
                {/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if results.length > visibleResults.length}
        <Button
          size="sm"
          variant="secondary"
          class="mb-3 w-full"
          onclick={() =>
            (resultLimit = nextGlobalSearchResultLimit(resultLimit))}
        >
          {m.showMore()}
        </Button>
      {/if}
    </div>
  </div>
{/if}
