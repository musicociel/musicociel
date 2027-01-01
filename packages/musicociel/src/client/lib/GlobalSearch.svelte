<script lang="ts">
  import { formatSongKey } from "#lib/chord-style";
  import { afterNavigate, goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import {
    CirclePlay,
    CirclePlus,
    ListPlus,
    Search,
    SlidersHorizontal,
    X,
  } from "@lucide/svelte";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    addToCurrentSetlist,
    buildInlineSessionEntry,
    currentListStore,
    type CurrentListRecord,
  } from "#lib/current-list";
  import {
    addToCurrentSession,
    loadCurrentSessionPlan,
    makeCurrentInSession,
  } from "#lib/current-session";
  import { isLocalLibraryId } from "#lib/local-repositories";
  import { isLocalSessionId } from "#lib/local-sessions";
  import {
    globalSearchActionsEnabled,
    globalSearchActiveFilterCount,
    globalSearchQueryMatchesLyrics,
    globalSearchResultPage,
    GLOBAL_SEARCH_PAGE_SIZE,
    GLOBAL_SEARCH_VOICE_COUNT_OPTIONS,
    nextGlobalSearchResultLimit,
    searchGlobalSetlists,
    searchGlobalSongs,
    type GlobalSearchFilters,
    type GlobalSearchVoiceCountFilter,
  } from "#lib/global-search";
  import {
    sessionCapabilitiesFromRoles,
    sessionSongActions,
  } from "#lib/session-state";
  import {
    canStartLocalSessions,
    canStartRemoteSessions,
  } from "#lib/session-availability";
  import { loadApiConfig, type ApiConfig } from "#lib/api";
  import type { NewSessionRequest } from "#lib/session-links";
  import NewSessionDialog from "#lib/ui/NewSessionDialog.svelte";
  import SongFeatureIcons from "#lib/SongFeatureIcons.svelte";
  import SegmentedControl from "@musicociel/ui/SegmentedControl.svelte";
  import type { SessionPlanEntry } from "../../protocol/index.js";
  import {
    globalSearchFilters,
    globalSearchKind,
    globalSearchQuery,
    type GlobalSearchKind,
  } from "#lib/global-search-state";
  import {
    globalSearchIndex,
    refreshGlobalSearchIndex,
  } from "#lib/global-search-index.svelte";
  import { GLOBAL_SEARCH_OPEN_EVENT } from "#lib/header-search";
  import * as m from "#lib/paraglide/messages.js";
  import { isLibraryEnabled } from "#lib/library-availability.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";
  import SearchCombobox, {
    type SearchComboboxItem,
  } from "@musicociel/ui/SearchCombobox.svelte";
  import Switch from "@musicociel/ui/Switch.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";
  import type { GlobalSearchSong } from "#lib/global-search";

  interface Props {
    showTrigger?: boolean;
    open?: boolean;
    canAddToPlan?: boolean;
    canSetSong?: boolean;
    makeCurrentDisabled?: boolean;
    plan?: SessionPlanEntry[];
    liveEntryId?: string;
    onAddToPlan?: (song: GlobalSearchSong) => void | Promise<void>;
    onAddAndMakeCurrent?: (song: GlobalSearchSong) => void | Promise<void>;
    onMakeCurrent?: (
      song: GlobalSearchSong,
      entryId: string,
    ) => void | Promise<void>;
    onOpenSong?: (song: GlobalSearchSong) => void;
  }

  let {
    showTrigger = true,
    open = $bindable(false),
    canAddToPlan = false,
    canSetSong = false,
    makeCurrentDisabled = false,
    plan,
    liveEntryId,
    onAddToPlan,
    onAddAndMakeCurrent,
    onMakeCurrent,
    onOpenSong,
  }: Props = $props();
  afterNavigate(() => {
    open = false;
    sessionRequest = undefined;
  });
  let filtersOpen = $state(false);
  let filterPanel = $state<HTMLElement>();
  let filterTrigger = $state<HTMLElement>();
  let libraryFilterQuery = $state("");
  let sessionRequest = $state<NewSessionRequest>();
  let apiConfig = $state<ApiConfig>();
  const canStartRemoteSession = $derived(
    canStartRemoteSessions(apiConfig, connectivityState.server),
  );
  const canStartLocalSession = $derived(canStartLocalSessions(apiConfig));
  const loading = $derived(globalSearchIndex.loading);
  const error = $derived(
    globalSearchIndex.cacheUnavailable ? m.searchCacheUnavailable() : "",
  );
  let searchInput = $state<HTMLInputElement>();
  let resultsElement = $state<HTMLElement>();
  let addingKey = $state("");
  let currentList = $state<CurrentListRecord | null>(null);
  const currentSession = $derived(
    currentList?.kind === "session" ? currentList : null,
  );
  const currentSetlist = $derived(
    currentList?.kind === "setlist" ? currentList : null,
  );
  let currentSessionPlan = $state<SessionPlanEntry[]>([]);
  let currentSessionLiveEntryId = $state<string | undefined>();
  let currentSessionPlanLoaded = $state(false);
  const songs = $derived(globalSearchIndex.songs);
  const searchQuery = $derived($globalSearchQuery);
  const kind = $derived($globalSearchKind);
  const filters = $derived($globalSearchFilters);
  const totalFilterCount = $derived(globalSearchActiveFilterCount(filters));
  const libraryOptions = $derived.by(() =>
    Object.entries(globalSearchIndex.libraryNames)
      .filter(([id]) => isLibraryEnabled(id))
      .map(([id, label]) => ({ id, label }))
      .sort((left, right) => left.label.localeCompare(right.label)),
  );
  const selectedLibraryOptions = $derived(
    (filters.libraries ?? []).map((id) => ({ id, label: libraryLabel(id) })),
  );
  const effectiveFilters = $derived.by((): GlobalSearchFilters => {
    const selected = filters.libraries ?? [];
    if (!selected.length || !globalSearchIndex.ready) return filters;
    const known = new Set(libraryOptions.map((library) => library.id));
    const libraries = selected.filter((library) => known.has(library));
    return libraries.length === selected.length
      ? filters
      : { ...filters, libraries };
  });
  const activeFilterCount = $derived(
    globalSearchActiveFilterCount(
      kind === "songs"
        ? effectiveFilters
        : { libraries: effectiveFilters.libraries },
    ),
  );
  let resultLimit = $state(GLOBAL_SEARCH_PAGE_SIZE);
  let sessionPlanGeneration = 0;
  const results = $derived(
    searchGlobalSongs(songs, searchQuery, effectiveFilters),
  );
  const visibleResults = $derived(globalSearchResultPage(results, resultLimit));
  const setlistResults = $derived(
    searchGlobalSetlists(
      globalSearchIndex.setlists,
      searchQuery,
      effectiveFilters,
    ),
  );
  const visibleSetlists = $derived(
    globalSearchResultPage(setlistResults, resultLimit),
  );
  const resultCount = $derived(
    kind === "songs" ? results.length : setlistResults.length,
  );
  const shownCount = $derived(
    kind === "songs" ? visibleResults.length : visibleSetlists.length,
  );
  const searchLabel = $derived(
    kind === "songs" ? m.searchPlaceholder() : m.searchSetlistsPlaceholder(),
  );
  const filterTriggerLabel = $derived(m.searchFilters());
  const contentFilterOptions = $derived.by(
    () =>
      [
        { key: "requireScore", label: m.score() },
        { key: "requireLyrics", label: m.lyrics() },
        { key: "requireChords", label: m.chords() },
      ] as const,
  );
  const actionPlan = $derived(onAddToPlan ? (plan ?? []) : currentSessionPlan);
  const actionLiveEntryId = $derived(
    onAddToPlan ? liveEntryId : currentSessionLiveEntryId,
  );
  const actionCapabilities = $derived(
    onAddToPlan
      ? { canEditPlan: canAddToPlan, canSetSong }
      : currentSession
        ? sessionCapabilitiesFromRoles(currentSession.roles)
        : { canEditPlan: Boolean(currentSetlist?.canEdit), canSetSong: false },
  );
  const actionPlanLoaded = $derived(
    onAddToPlan !== undefined ||
      currentSetlist !== null ||
      currentSessionPlanLoaded,
  );
  const searchActionsDisabled = $derived(
    !globalSearchActionsEnabled(!loading, actionPlanLoaded),
  );
  const externalOffline = $derived(
    !onAddToPlan &&
      currentSession !== null &&
      !isLocalSessionId(currentSession.room) &&
      (connectivityState.server === "offline" ||
        (typeof navigator !== "undefined" && !navigator.onLine)),
  );
  const isSetlistQuickAdd = $derived(
    !onAddToPlan && Boolean(currentSetlist?.canEdit),
  );

  function songActionsFor(song: GlobalSearchSong) {
    return sessionSongActions(
      actionPlan,
      actionLiveEntryId,
      song,
      actionCapabilities,
    );
  }

  function blurSearchOnResultsTouchMove(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target && resultsElement?.contains(target)) searchInput?.blur();
  }

  function openSongFromResult(event: MouseEvent, song: GlobalSearchSong) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    open = false;
    onOpenSong?.(song);
  }

  function libraryLabel(id: string): string {
    return globalSearchIndex.libraryNames[id] ?? id;
  }

  function lyricSnippet(song: GlobalSearchSong, query: string): string {
    return globalSearchQueryMatchesLyrics(song, query) && song.firstLyricLine
      ? song.firstLyricLine
      : "";
  }

  function updateFilters(patch: Partial<GlobalSearchFilters>) {
    globalSearchFilters.update((current) => ({ ...current, ...patch }));
  }

  function toggleVoiceCount(option: GlobalSearchVoiceCountFilter) {
    globalSearchFilters.update((current) => {
      const selected = current.voiceCounts ?? [];
      return {
        ...current,
        voiceCounts: selected.includes(option)
          ? selected.filter((value) => value !== option)
          : [...selected, option],
      };
    });
  }

  function searchLibraryFilters(text: string): Promise<SearchComboboxItem[]> {
    const needle = text.trim().toLowerCase();
    const selected = new Set(filters.libraries ?? []);
    return Promise.resolve(
      libraryOptions
        .filter(
          (library) =>
            !selected.has(library.id) &&
            library.label.toLowerCase().includes(needle),
        )
        .slice(0, 8)
        .map((library) => ({ key: library.id, label: library.label })),
    );
  }

  function addLibraryFilter(item: SearchComboboxItem) {
    globalSearchFilters.update((current) => ({
      ...current,
      libraries: [...(current.libraries ?? []), item.key],
    }));
  }

  function removeLibraryFilter(library: string) {
    globalSearchFilters.update((current) => ({
      ...current,
      libraries: (current.libraries ?? []).filter((id) => id !== library),
    }));
  }

  function closeFilters(restoreFocus = false) {
    if (!filtersOpen) return;
    filtersOpen = false;
    if (restoreFocus) filterTrigger?.focus();
  }

  function handleFiltersPointerDown(event: Event) {
    if (!filtersOpen) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (filterPanel?.contains(target) || filterTrigger?.contains(target))
    )
      return;
    closeFilters();
  }

  $effect(() => {
    void $globalSearchQuery;
    void $globalSearchFilters;
    resultLimit = GLOBAL_SEARCH_PAGE_SIZE;
  });

  $effect(() => {
    if (!open) {
      closeFilters();
      sessionRequest = undefined;
      return;
    }
    void refreshGlobalSearchIndex();
    void loadApiConfig()
      .then((config) => (apiConfig = config))
      .catch(() => {});
  });

  function startSession(library: string, path: string, title: string) {
    sessionRequest = {
      local: false,
      library,
      setlist: path,
      title,
    };
  }

  $effect(() => {
    const session = currentSession;
    if (!open || onAddToPlan !== undefined || !session) {
      currentSessionPlan = [];
      currentSessionLiveEntryId = undefined;
      currentSessionPlanLoaded = false;
      return;
    }
    const generation = ++sessionPlanGeneration;
    currentSessionPlanLoaded = false;
    void loadCurrentSessionPlan().then((loadedSession) => {
      if (generation !== sessionPlanGeneration) return;
      currentSessionPlan = loadedSession?.plan ?? [];
      currentSessionLiveEntryId = loadedSession?.liveEntryId;
      currentSessionPlanLoaded = true;
    });
    return () => {
      if (generation === sessionPlanGeneration) sessionPlanGeneration += 1;
    };
  });

  async function addSong(
    song: GlobalSearchSong,
    action: "add" | "addAndMakeCurrent" | "makeCurrent",
    entryId?: string,
  ): Promise<void> {
    const handler =
      action === "add"
        ? onAddToPlan
        : action === "addAndMakeCurrent"
          ? onAddAndMakeCurrent
          : onMakeCurrent;
    if (!handler && !currentSession && !isSetlistQuickAdd) return;
    addingKey = `${song.library}\0${song.path}`;
    try {
      let sessionHref: string | undefined;
      if (action === "makeCurrent") {
        if (onMakeCurrent) await onMakeCurrent(song, entryId ?? "");
        else if (entryId) sessionHref = await makeCurrentInSession(entryId);
      } else if (action === "add") {
        if (onAddToPlan) {
          await onAddToPlan(song);
        } else if (isSetlistQuickAdd) {
          await addToCurrentSetlist({
            library: song.library,
            path: song.path,
            title: song.title,
            artist: song.artist,
          });
          return;
        } else if (
          currentSession &&
          !isLocalSessionId(currentSession.room) &&
          isLocalLibraryId(song.library)
        ) {
          const inlineEntry = await buildInlineSessionEntry("temp", {
            library: song.library,
            path: song.path,
            title: song.title,
            artist: song.artist,
          });
          sessionHref = await addToCurrentSession(
            {
              leadsheet: inlineEntry.leadsheet!,
              title: inlineEntry.title,
              artist: inlineEntry.artist,
            },
            false,
          );
        } else {
          sessionHref = await addToCurrentSession(
            { library: song.library, path: song.path, commit: song.commit },
            false,
          );
        }
      } else if (onAddAndMakeCurrent) {
        await onAddAndMakeCurrent(song);
      } else if (
        currentSession &&
        !isLocalSessionId(currentSession.room) &&
        isLocalLibraryId(song.library)
      ) {
        const inlineEntry = await buildInlineSessionEntry("temp", {
          library: song.library,
          path: song.path,
          title: song.title,
          artist: song.artist,
        });
        sessionHref = await addToCurrentSession(
          {
            leadsheet: inlineEntry.leadsheet!,
            title: inlineEntry.title,
            artist: inlineEntry.artist,
          },
          true,
        );
      } else {
        sessionHref = await addToCurrentSession(
          { library: song.library, path: song.path, commit: song.commit },
          true,
        );
      }
      open = false;
      if (sessionHref)
        await goto(resolve(sessionHref.slice(1) as `session/${string}`));
    } catch (cause) {
      if (handler) throw cause;
    } finally {
      addingKey = "";
    }
  }

  function makeSongCurrent(song: GlobalSearchSong) {
    const entryId = songActionsFor(song).makeCurrentEntryId;
    if (entryId) void addSong(song, "makeCurrent", entryId);
  }

  let dialogElement = $state<HTMLElement>();
  let wasOpen = false;
  let returnFocusTarget: HTMLElement | undefined;

  function trapFocus(event: KeyboardEvent) {
    if (event.key !== "Tab" || !dialogElement || sessionRequest) return;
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
    const unsubscribeCurrentList = currentListStore.subscribe((value) => {
      currentList = value;
    });
    const openFromHeader = () => (open = true);
    window.addEventListener(GLOBAL_SEARCH_OPEN_EVENT, openFromHeader);
    function handleShortcut(event: KeyboardEvent) {
      if (sessionRequest) return;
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
        if (filtersOpen) closeFilters(true);
        else open = false;
      }
    }
    window.addEventListener("keydown", handleShortcut, { capture: true });
    return () => {
      unsubscribeCurrentList();
      window.removeEventListener(GLOBAL_SEARCH_OPEN_EVENT, openFromHeader);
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

<svelte:window
  onkeydown={trapFocus}
  onpointerdowncapture={handleFiltersPointerDown}
  ontouchmove={blurSearchOnResultsTouchMove}
/>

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
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800"
    >
      <IconButton icon={X} label={m.close()} onclick={() => (open = false)} />
      <input
        bind:this={searchInput}
        bind:value={$globalSearchQuery}
        class="min-h-11 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-3 text-base outline-none focus:border-brand-500 dark:border-neutral-700 dark:bg-neutral-900"
        type="search"
        placeholder={searchLabel}
        aria-label={searchLabel}
        autocomplete="off"
      />
      <div class="relative shrink-0">
        <button
          bind:this={filterTrigger}
          type="button"
          aria-label={filterTriggerLabel}
          title={filterTriggerLabel}
          aria-expanded={filtersOpen}
          class="relative flex size-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-sm font-medium text-neutral-700 shadow-sm hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
          onclick={() => (filtersOpen = !filtersOpen)}
        >
          <SlidersHorizontal size={18} strokeWidth={2} aria-hidden="true" />
          {#if activeFilterCount}
            <span
              class="absolute -right-1.5 -top-1.5 min-w-5 rounded-full border border-white bg-brand-100 px-1 text-center text-[11px] font-semibold leading-5 text-brand-800 dark:border-neutral-900 dark:bg-brand-900 dark:text-brand-100"
            >
              {activeFilterCount}
            </span>
          {/if}
        </button>
        {#if filtersOpen}
          <div
            bind:this={filterPanel}
            role="dialog"
            aria-label={m.searchFilters()}
            class="absolute right-0 top-full z-[110] mt-1 max-h-[calc(100vh-5rem)] w-[min(21rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
          >
            <div class="grid gap-4 p-3">
              <div class="grid gap-2">
                <div class="flex items-baseline justify-between gap-2">
                  <span
                    class="text-[11px] font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
                  >
                    {m.libraries()}
                  </span>
                  {#if !selectedLibraryOptions.length}
                    <span
                      class="text-xs text-neutral-500 dark:text-neutral-400"
                    >
                      {m.allLibraries()}
                    </span>
                  {/if}
                </div>
                {#if selectedLibraryOptions.length}
                  <div class="flex flex-wrap gap-1">
                    {#each selectedLibraryOptions as library (library.id)}
                      <span
                        class="inline-flex min-h-7 items-center gap-1 rounded-full bg-neutral-100 py-0.5 pl-2.5 pr-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
                      >
                        <span class="max-w-40 truncate">{library.label}</span>
                        <button
                          type="button"
                          aria-label={m.removeLibraryFilter({
                            name: library.label,
                          })}
                          class="flex size-6 items-center justify-center rounded-full hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-neutral-700"
                          onclick={() => removeLibraryFilter(library.id)}
                        >
                          <X size={12} strokeWidth={2.4} aria-hidden="true" />
                        </button>
                      </span>
                    {/each}
                  </div>
                {/if}
                <SearchCombobox
                  label={m.addLibraryFilter()}
                  loadingLabel={m.loading()}
                  noResultsLabel={m.noMatchingLibraries()}
                  search={searchLibraryFilters}
                  onPick={addLibraryFilter}
                  clearOnPick
                  bind:query={libraryFilterQuery}
                />
              </div>

              <div class="grid gap-2">
                <span
                  class="text-[11px] font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
                >
                  {m.searchKind()}
                </span>
                <SegmentedControl
                  ariaLabel={m.searchKind()}
                  options={[
                    { value: "songs", label: m.songs() },
                    { value: "setlists", label: m.setlists() },
                  ]}
                  value={kind}
                  onChange={(value) => {
                    globalSearchKind.set(value as GlobalSearchKind);
                    resultLimit = GLOBAL_SEARCH_PAGE_SIZE;
                  }}
                />
              </div>

              {#if kind === "songs"}
                <div class="grid gap-1">
                  <span
                    class="text-[11px] font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
                  >
                    {m.searchContent()}
                  </span>
                  {#each contentFilterOptions as option (option.key)}
                    <div
                      class="flex min-h-9 items-center justify-between gap-3"
                    >
                      <span class="text-sm">{option.label}</span>
                      <Switch
                        checked={filters[option.key] === true}
                        ariaLabel={option.label}
                        onChange={(checked) =>
                          updateFilters({ [option.key]: checked })}
                      />
                    </div>
                  {/each}
                </div>

                <div class="grid gap-2">
                  <span
                    class="text-[11px] font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
                  >
                    {m.voices()}
                  </span>
                  <div
                    class="flex flex-wrap gap-1"
                    role="group"
                    aria-label={m.voices()}
                  >
                    {#each GLOBAL_SEARCH_VOICE_COUNT_OPTIONS as option (option)}
                      <button
                        type="button"
                        aria-pressed={filters.voiceCounts?.includes(option) ===
                          true}
                        class="min-h-8 rounded-full border border-neutral-200 px-2.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 disabled:opacity-45 aria-pressed:border-brand-500 aria-pressed:bg-brand-50 aria-pressed:text-brand-800 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 dark:aria-pressed:border-brand-500 dark:aria-pressed:bg-brand-950 dark:aria-pressed:text-brand-200"
                        onclick={() => toggleVoiceCount(option)}
                      >
                        {option}
                      </button>
                    {/each}
                  </div>
                </div>
              {/if}

              <Button
                size="sm"
                variant="secondary"
                disabled={totalFilterCount === 0}
                onclick={() => globalSearchFilters.set({})}
              >
                {m.clearFilters()}
              </Button>
            </div>
          </div>
        {/if}
      </div>
    </header>
    <div class="relative min-h-0 flex-1">
      <StatusOverlay loadingText={m.loading()} {loading} {error} />
      <div
        bind:this={resultsElement}
        class="h-full min-h-0 overflow-y-auto overscroll-contain px-3 pb-[env(safe-area-inset-bottom)]"
      >
        {#if globalSearchIndex.ready && !loading && $globalSearchQuery.trim() && resultCount === 0}
          <p class="px-2 py-6 text-center text-sm text-neutral-500">
            {kind === "songs" ? m.noSongsFound() : m.noSetlistsFound()}
          </p>
        {/if}
        <ul class="divide-y divide-neutral-200 py-1 dark:divide-neutral-800">
          {#each kind === "setlists" ? visibleSetlists : [] as setlist (`${setlist.library}\0${setlist.path}`)}
            <li class="flex min-w-0 items-center gap-2 py-1.5">
              <a
                class="min-w-0 flex-1"
                href={resolve("/lib/[library]/setlist/[...path]", {
                  library: setlist.library,
                  path: setlist.path,
                })}
                onclick={() => (open = false)}
              >
                <span class="block truncate text-base font-semibold leading-5">
                  {setlist.title}
                </span>
                <span
                  class="block truncate text-[11px] leading-4 text-neutral-500 dark:text-neutral-400"
                >
                  {libraryLabel(setlist.library)} · {setlist.path}
                </span>
              </a>
              {#if canStartLocalSession || canStartRemoteSession}
                <IconButton
                  icon={CirclePlay}
                  label={m.startSession()}
                  class="h-8 min-h-8 w-8 min-w-8"
                  onclick={() =>
                    startSession(setlist.library, setlist.path, setlist.title)}
                />
              {/if}
            </li>
          {/each}
          {#each kind === "songs" ? visibleResults : [] as song (`${song.library}\0${song.path}`)}
            <li class="flex min-w-0 items-center gap-2 py-1.5">
              <a
                class="min-w-0 flex-1"
                href={resolve("/lib/[library]/song/[...path]", {
                  library: song.library,
                  path: song.path,
                })}
                onclick={(event) => openSongFromResult(event, song)}
              >
                <span class="flex min-w-0 items-center gap-2">
                  <span
                    class="min-w-0 truncate text-base font-semibold leading-5"
                  >
                    {song.title}
                  </span>
                  <SongFeatureIcons
                    hasLyrics={song.hasLyrics}
                    hasChords={song.hasChords}
                    hasScore={song.hasScore}
                    voiceCount={song.scoreVoiceCount}
                  />
                </span>
                <span
                  class="flex min-w-0 items-baseline gap-1 text-[11px] leading-4 text-neutral-500 dark:text-neutral-400"
                >
                  {#if song.key}
                    <span
                      class="shrink-0 rounded bg-brand-50 px-1 font-semibold text-brand-800 dark:bg-brand-950 dark:text-brand-200"
                    >
                      <span class="sr-only">{m.key()}</span>
                      {formatSongKey(song.key)}
                    </span>
                  {/if}
                  {#if song.artist}
                    <span
                      class="max-w-36 shrink-0 truncate font-medium text-neutral-600 dark:text-neutral-300"
                    >
                      {song.artist}
                    </span>
                    <span class="shrink-0" aria-hidden="true">·</span>
                  {/if}
                  <span class="min-w-0 flex-1 truncate">
                    {libraryLabel(song.library)} · {song.path}
                  </span>
                </span>
                {#if lyricSnippet(song, searchQuery)}
                  <span
                    class="block truncate text-[11px] italic leading-4 text-brand-800 dark:text-brand-200"
                  >
                    “{lyricSnippet(song, searchQuery)}”
                  </span>
                {/if}
              </a>
              {#if actionPlanLoaded && (onAddToPlan !== undefined || currentSession !== null || isSetlistQuickAdd)}
                <div class="flex shrink-0 items-center gap-1">
                  {#if songActionsFor(song).addToPlan}
                    <IconButton
                      icon={ListPlus}
                      label={isSetlistQuickAdd
                        ? m.addToSetlist()
                        : m.addToPlan()}
                      title={externalOffline
                        ? m.currentSessionOffline()
                        : isSetlistQuickAdd
                          ? m.addToSetlist()
                          : m.addToPlan()}
                      class="h-8 min-h-8 w-8 min-w-8"
                      disabled={addingKey !== "" ||
                        externalOffline ||
                        searchActionsDisabled}
                      onclick={() => void addSong(song, "add")}
                    />
                  {/if}
                  {#if songActionsFor(song).addAndMakeCurrent && (onAddAndMakeCurrent !== undefined || currentSession !== null)}
                    <IconButton
                      icon={CirclePlus}
                      label={m.addAndMakeCurrent()}
                      title={externalOffline
                        ? m.currentSessionOffline()
                        : makeCurrentDisabled
                          ? m.reconnectToMakeCurrent()
                          : m.addAndMakeCurrent()}
                      class="h-8 min-h-8 w-8 min-w-8"
                      disabled={addingKey !== "" ||
                        makeCurrentDisabled ||
                        externalOffline ||
                        searchActionsDisabled}
                      onclick={() => void addSong(song, "addAndMakeCurrent")}
                    />
                  {/if}
                  {#if songActionsFor(song).makeCurrent && songActionsFor(song).makeCurrentEntryId && (onMakeCurrent !== undefined || currentSession !== null)}
                    <IconButton
                      icon={CirclePlay}
                      label={m.makeCurrent()}
                      title={externalOffline
                        ? m.currentSessionOffline()
                        : makeCurrentDisabled
                          ? m.reconnectToMakeCurrent()
                          : m.makeCurrent()}
                      class="h-8 min-h-8 w-8 min-w-8"
                      disabled={addingKey !== "" ||
                        makeCurrentDisabled ||
                        externalOffline ||
                        searchActionsDisabled}
                      onclick={() => makeSongCurrent(song)}
                    />
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        {#if resultCount > shownCount}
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
  </div>
{/if}

{#if open && sessionRequest}
  <NewSessionDialog
    request={sessionRequest}
    canStartRemote={canStartRemoteSession}
    canStartLocal={canStartLocalSession}
    onClose={() => (sessionRequest = undefined)}
  />
{/if}
