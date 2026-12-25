<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import {
    ArrowLeft,
    CirclePlay,
    CirclePlus,
    ListPlus,
    Search,
    Settings2,
    X,
  } from "@lucide/svelte";
  import { metadata, parse } from "@musicociel/chordpro";
  import type { ChordProSong, SongMetadata } from "@musicociel/chordpro";
  import {
    authHeaders,
    hasLibraryRight,
    libraryFileUrl,
    loadApiConfig,
  } from "#lib/api";
  import {
    chordNameStyleFromStorage,
    clampKeyTranspose,
    defaultSongFontSize,
    notationForChordNameStyle,
    songFontSizeFromStorage,
    transposeForKeyAndCapo,
    type ChordNameStyle,
  } from "#lib/song-layout";
  import { capoFromInput } from "#lib/capo";
  import {
    cacheOnlineSongContent,
    resolveSongContent,
    SongNotFoundError,
  } from "#lib/song-loading";
  import { labelValue } from "#lib/label-value";
  import CurrentSessionButton from "#lib/CurrentSessionButton.svelte";
  import SongHeaderSubline from "#lib/SongHeaderSubline.svelte";
  import {
    addToCurrentSession,
    currentSessionStore,
    loadCurrentSessionPlan,
    makeCurrentInSession,
    type CurrentSessionRecord,
  } from "#lib/current-session";
  import {
    hasKeyboardModifiers,
    hasOpenKeyboardOverlay,
    sessionSnapshotUpdatedEvent,
    sessionSongActions,
    shouldIgnoreSessionShortcut,
  } from "#lib/session-state";
  import * as m from "#lib/paraglide/messages.js";
  import SongControls from "#lib/SongControls.svelte";
  import SongText from "#lib/SongText.svelte";
  import { IndexedDbPublicationStore } from "#lib/storage";
  import { connectivityState } from "#lib/connectivity.svelte";
  import BrandMark from "#lib/BrandMark.svelte";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Drawer from "#lib/ui/Drawer.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import StatusOverlay from "#lib/ui/StatusOverlay.svelte";

  let source = $state<ChordProSong>();
  let songMetadata = $state<SongMetadata>({});
  let loading = $state(true);
  let error = $state("");
  let canEdit = $state(false);
  let baseCommit = $state("");
  let deleteConfirmOpen = $state(false);
  let deletingSong = $state(false);
  let showChords = $state(true);
  let chordNames = $state<ChordNameStyle>("source");
  let semitones = $state(0);
  let capo = $state(0);
  let fontSize = $state(24);
  let songPage = $state(0);
  let songPageCount = $state(1);
  const library = $derived(page.params.library ?? "");
  const path = $derived(page.params.path ?? "");
  let settingsOpen = $state(false);
  let globalSearchOpen = $state(false);
  let currentSession = $state<CurrentSessionRecord | null>(null);
  let currentSessionPlan = $state<
    Awaited<ReturnType<typeof loadCurrentSessionPlan>> | undefined
  >(undefined);
  let sessionPlanLookup = 0;
  let loadGeneration = 0;
  let loadController: { abort(): void } | undefined;
  const currentKey = $derived(
    songMetadata.key
      ? transposeForKeyAndCapo(
          songMetadata.key,
          songMetadata.key,
          undefined,
          semitones,
          capo,
          notationForChordNameStyle(chordNames),
        )
      : undefined,
  );
  const currentSessionOffline = $derived(
    connectivityState.server === "offline" ||
      (typeof navigator !== "undefined" && !navigator.onLine),
  );
  const currentSessionActions = $derived(
    !loading && !error && currentSession && currentSessionPlan
      ? sessionSongActions(
          currentSessionPlan.plan,
          currentSessionPlan.liveEntryId,
          { library, path },
          currentSession.rights,
        )
      : undefined,
  );

  function refreshCurrentSessionPlan(
    session: CurrentSessionRecord | null = currentSession,
  ) {
    if (!session) {
      currentSessionPlan = undefined;
      return undefined;
    }
    const lookup = ++sessionPlanLookup;
    currentSessionPlan = undefined;
    void loadCurrentSessionPlan()
      .then((plan) => {
        if (
          lookup === sessionPlanLookup &&
          currentSession?.room === session.room
        )
          currentSessionPlan = plan;
      })
      .catch(() => {});
    return lookup;
  }

  $effect(() => {
    const session = currentSession;
    const requestedLibrary = library;
    const requestedPath = path;
    if (!session || !requestedLibrary || !requestedPath) {
      currentSessionPlan = undefined;
      return;
    }
    const lookup = refreshCurrentSessionPlan(session);
    return () => {
      if (lookup !== undefined && lookup === sessionPlanLookup)
        sessionPlanLookup += 1;
    };
  });

  function toggleSettings() {
    settingsOpen = !settingsOpen;
    localStorage.setItem("musicociel.settingsOpen", String(settingsOpen));
  }

  function changeSongPage(offset: number) {
    songPage = Math.max(0, Math.min(songPageCount - 1, songPage + offset));
  }

  function handleSongPageCount(pageCount: number) {
    songPageCount = Math.max(1, pageCount);
    songPage = Math.max(0, Math.min(songPageCount - 1, songPage));
  }

  function handleSongPageKeyboard(event: KeyboardEvent) {
    if (
      hasKeyboardModifiers(event) ||
      hasOpenKeyboardOverlay() ||
      shouldIgnoreSessionShortcut(
        event.target as {
          tagName?: string;
          isContentEditable?: boolean;
          role?: string | null;
          closest?: (selector: string) => unknown;
        } | null,
        event.key,
      )
    )
      return;
    if (songPageCount <= 1) return;
    if (event.key === "ArrowLeft" || event.key === "PageUp") {
      event.preventDefault();
      changeSongPage(-1);
    } else if (
      event.key === "ArrowRight" ||
      event.key === "PageDown" ||
      event.key === " " ||
      event.key === "Spacebar"
    ) {
      event.preventDefault();
      changeSongPage(1);
    }
  }

  function updateCurrentSession(makeCurrent: boolean) {
    if (!currentSession || !baseCommit) return;
    void addToCurrentSession({ library, path, commit: baseCommit }, makeCurrent)
      .then(() => loadCurrentSessionPlan())
      .then((plan) => {
        currentSessionPlan = plan;
      })
      .catch(() => {});
  }

  function makeCurrentInCurrentSession(entryId: string) {
    void makeCurrentInSession(entryId)
      .then(() => loadCurrentSessionPlan())
      .then((plan) => {
        currentSessionPlan = plan;
      })
      .catch(() => {});
  }

  async function load(requestedLibrary: string, requestedPath: string) {
    loadController?.abort();
    const controller = new window.AbortController();
    loadController = controller;
    const generation = ++loadGeneration;
    songPage = 0;
    songPageCount = 1;
    loading = true;
    error = "";
    canEdit = false;
    baseCommit = "";
    deleteConfirmOpen = false;
    const store = new IndexedDbPublicationStore(requestedLibrary);
    try {
      const [response, config] = await Promise.all([
        fetch(libraryFileUrl(requestedLibrary, requestedPath), {
          cache: "no-store",
          signal: controller.signal,
        }).catch(() => undefined),
        loadApiConfig().catch(() => undefined),
      ]);
      if (generation !== loadGeneration) return;
      if (response) connectivityState.server = "online";
      else connectivityState.server = "offline";
      baseCommit = response?.headers.get("etag")?.replace(/^"|"$/g, "") ?? "";
      const content = await resolveSongContent(
        response,
        async () => (await store.get(requestedPath))?.bytes,
        () => store.delete(requestedPath),
        (bytes, onlineResponse) =>
          cacheOnlineSongContent(
            store,
            requestedPath,
            bytes,
            onlineResponse.headers.get("etag"),
          ),
      );
      if (generation !== loadGeneration) return;
      source = parse(content.text);
      songMetadata = metadata(source);
      capo = capoFromInput(String(songMetadata.capo ?? 0)) ?? 0;
      canEdit = Boolean(
        config?.superuser ||
        config?.rights.server.includes("edit") ||
        hasLibraryRight(config?.rights.libraries, requestedLibrary, "edit"),
      );
      const savedMode = localStorage.getItem("musicociel.songMode");
      showChords = savedMode !== "lyrics";
      semitones = 0;
      const savedFontSize = localStorage.getItem("musicociel.fontSize");
      fontSize = songFontSizeFromStorage(
        savedFontSize,
        defaultSongFontSize(window.innerWidth),
      );
    } catch (cause) {
      if (generation === loadGeneration)
        error =
          cause instanceof SongNotFoundError
            ? m.songNoLongerExists()
            : m.error();
    } finally {
      await store.close().catch(() => {});
      if (generation === loadGeneration) {
        loadController = undefined;
        loading = false;
      }
    }
  }

  function changeMode(value: boolean) {
    showChords = value;
    localStorage.setItem("musicociel.songMode", value ? "chords" : "lyrics");
  }

  function changeChordNames(value: ChordNameStyle) {
    chordNames = value;
    localStorage.setItem("musicociel.chordNames", value);
  }

  function changeTranspose(value: number) {
    semitones = clampKeyTranspose(value);
  }

  function changeCapo(value: number) {
    capo = capoFromInput(String(value)) ?? 0;
  }

  function changeFontSize(value: number) {
    fontSize = songFontSizeFromStorage(
      String(value),
      defaultSongFontSize(window.innerWidth),
    );
    localStorage.setItem("musicociel.fontSize", String(fontSize));
  }

  function requestDeleteSong() {
    if (!canEdit) return;
    if (!baseCommit) {
      error = m.error();
      return;
    }
    error = "";
    deleteConfirmOpen = true;
  }

  async function deleteSong() {
    if (!canEdit || !baseCommit || deletingSong) return;
    deleteConfirmOpen = false;
    deletingSong = true;
    error = "";
    try {
      const response = await fetch(libraryFileUrl(library, path), {
        method: "DELETE",
        headers: authHeaders({ "X-Base-Commit": baseCommit }),
      });
      if (response.status === 409) {
        error = m.conflict();
        return;
      }
      if (response.status === 403) {
        error = m.forbidden();
        return;
      }
      if (response.status === 404) {
        error = m.songNoLongerExists();
        return;
      }
      if (!response.ok) {
        error = m.error();
        return;
      }
      const store = new IndexedDbPublicationStore(library);
      try {
        await store.delete(path);
      } catch (cause) {
        console.warn("Could not evict deleted song from offline cache", cause);
      } finally {
        await store.close().catch(() => undefined);
      }
      location.href = "/";
    } catch {
      error = m.error();
    } finally {
      deletingSong = false;
    }
  }

  onMount(() => {
    settingsOpen = localStorage.getItem("musicociel.settingsOpen") === "true";
    chordNames = chordNameStyleFromStorage(
      localStorage.getItem("musicociel.chordNames"),
    );
    const unsubscribe = currentSessionStore.subscribe((value) => {
      currentSession = value;
      currentSessionPlan = undefined;
    });
    const refreshCurrentPlan = () => {
      if (document.visibilityState === "visible") refreshCurrentSessionPlan();
    };
    const handleSnapshotUpdate = (event: Event) => {
      const room = (event as Event & { detail?: { room?: string } }).detail
        ?.room;
      if (room && room === currentSession?.room) refreshCurrentSessionPlan();
    };
    const handleStorage = (event: Event) => {
      const key = (event as Event & { key?: string }).key;
      if (currentSession && key === `musicociel.session.${currentSession.room}`)
        refreshCurrentSessionPlan();
    };
    window.addEventListener("focus", refreshCurrentPlan);
    document.addEventListener("visibilitychange", refreshCurrentPlan);
    window.addEventListener(sessionSnapshotUpdatedEvent, handleSnapshotUpdate);
    window.addEventListener("storage", handleStorage);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", refreshCurrentPlan);
      document.removeEventListener("visibilitychange", refreshCurrentPlan);
      window.removeEventListener(
        sessionSnapshotUpdatedEvent,
        handleSnapshotUpdate,
      );
      window.removeEventListener("storage", handleStorage);
    };
  });

  $effect(() => {
    const requestedLibrary = library;
    const requestedPath = path;
    if (!requestedLibrary || !requestedPath) return;
    void load(requestedLibrary, requestedPath);
    return () => loadController?.abort();
  });
</script>

<svelte:head>
  <title>{songMetadata.title ?? path} · {m.appName()}</title>
</svelte:head>

<svelte:window onkeydown={handleSongPageKeyboard} />

<div
  class="flex h-dvh min-h-0 flex-col overflow-hidden bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
>
  <a class="skip-link" href="#song-content">{m.skipToContent()}</a>
  <header
    class="song-topbar z-20 flex h-11 shrink-0 items-center gap-1 border-b border-neutral-200 bg-white px-2 dark:border-neutral-800 dark:bg-neutral-900 sm:gap-2 sm:px-3 md:h-12 md:px-4"
  >
    <div class="song-topbar-brand"><BrandMark /></div>
    <IconButton
      icon={Search}
      label={m.search()}
      class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
      onclick={() => (globalSearchOpen = true)}
    />
    <a
      href="/"
      aria-label={m.back()}
      title={m.back()}
      class="inline-flex h-9 min-h-9 w-9 min-w-9 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
    >
      <ArrowLeft size={20} aria-hidden="true" />
    </a>
    <div class="min-w-0 flex-1">
      <h1 class="truncate text-sm font-semibold tracking-tight md:text-base">
        {songMetadata.title ?? path.split("/").at(-1) ?? path}
      </h1>
      <SongHeaderSubline
        song={source}
        artist={songMetadata.artist}
        extra={currentKey ? labelValue(m.key(), currentKey) : ""}
      />
    </div>
    <span
      class={`h-2 w-2 shrink-0 rounded-full sm:hidden ${
        connectivityState.server === "offline" ? "bg-red-500" : "invisible"
      }`}
      role={connectivityState.server === "offline" ? "status" : undefined}
      aria-label={connectivityState.server === "offline"
        ? m.offline()
        : undefined}
    ></span>
    <span
      class={`hidden w-16 shrink-0 justify-center sm:flex ${
        connectivityState.server === "offline" ? "" : "invisible"
      }`}
      role={connectivityState.server === "offline" ? "status" : undefined}
      aria-label={connectivityState.server === "offline"
        ? m.offline()
        : undefined}
    >
      <Badge variant="danger">{m.offline()}</Badge>
    </span>
    <CurrentSessionButton />
    {#if currentSession && currentSessionPlan && currentSessionActions}
      {#if currentSessionActions.inPlan}
        {#if currentSessionActions.makeCurrent && currentSessionActions.makeCurrentEntryId}
          <IconButton
            icon={CirclePlay}
            label={m.makeCurrent()}
            title={currentSessionOffline
              ? m.currentSessionOffline()
              : m.makeCurrent()}
            class="h-8 min-h-8 w-8 min-w-8"
            disabled={currentSessionOffline || !baseCommit}
            onclick={() =>
              makeCurrentInCurrentSession(
                currentSessionActions.makeCurrentEntryId!,
              )}
          />
        {/if}
      {:else if currentSessionActions.addToPlan}
        <IconButton
          icon={ListPlus}
          label={m.addToPlan()}
          title={currentSessionOffline
            ? m.currentSessionOffline()
            : m.addToPlan()}
          class="h-8 min-h-8 w-8 min-w-8"
          disabled={currentSessionOffline || !baseCommit}
          onclick={() => updateCurrentSession(false)}
        />
        {#if currentSessionActions.addAndMakeCurrent}
          <IconButton
            icon={CirclePlus}
            label={m.addAndMakeCurrent()}
            title={currentSessionOffline
              ? m.currentSessionOffline()
              : m.addAndMakeCurrent()}
            class="h-8 min-h-8 w-8 min-w-8"
            disabled={currentSessionOffline || !baseCommit}
            onclick={() => updateCurrentSession(true)}
          />
        {/if}
      {/if}
    {/if}
    <IconButton
      icon={Settings2}
      label={m.settings()}
      class="song-topbar-settings h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
      expanded={settingsOpen}
      controls="song-settings"
      onclick={toggleSettings}
    />
    <MoreMenu
      fileActionLabel={canEdit ? m.delete() : undefined}
      onFileAction={canEdit ? requestDeleteSong : undefined}
      onDisplaySettings={toggleSettings}
      displaySettingsOpen={settingsOpen}
    />
  </header>

  <GlobalSearch showTrigger={false} bind:open={globalSearchOpen} />

  {#if settingsOpen}
    <section
      class="z-10 flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 bg-white px-3 py-0 sm:py-1 dark:border-neutral-800 dark:bg-neutral-900 md:px-4 md:py-2"
      id="song-settings"
      data-song-controls
    >
      <SongControls
        {showChords}
        {chordNames}
        sourceKey={songMetadata.key}
        {semitones}
        {capo}
        defaultCapo={capoFromInput(String(songMetadata.capo ?? 0)) ?? 0}
        {fontSize}
        keyResetLabel={m.resetSongKey()}
        capoResetLabel={m.resetSongCapo()}
        editHref={canEdit
          ? `/lib/${encodeURIComponent(library)}/edit/${path.split("/").map(encodeURIComponent).join("/")}`
          : undefined}
        onModeChange={changeMode}
        onChordNamesChange={changeChordNames}
        onTransposeChange={changeTranspose}
        onCapoChange={changeCapo}
        onFontSizeChange={changeFontSize}
      />
      <IconButton
        icon={X}
        label={m.hideDisplaySettings()}
        class="ml-auto h-8 min-h-8 w-8 min-w-8 shrink-0"
        onclick={toggleSettings}
      />
    </section>
  {/if}

  <main
    id="song-content"
    class="relative min-h-0 flex-1 overflow-auto overscroll-contain"
    tabindex="-1"
  >
    <StatusOverlay {loading} {error} />
    {#if source}
      <SongText
        song={source}
        {showChords}
        sourceKey={songMetadata.key}
        {semitones}
        {capo}
        displayNotation={notationForChordNameStyle(chordNames)}
        {fontSize}
        paged
        bind:page={songPage}
        onPageCount={handleSongPageCount}
      />
    {/if}
  </main>
</div>

<Drawer
  open={deleteConfirmOpen}
  title={m.deleteSong()}
  onClose={() => (deleteConfirmOpen = false)}
>
  <div class="grid gap-4">
    <p class="text-sm text-neutral-700 dark:text-neutral-200">
      {m.confirmDeleteSong()}
    </p>
    <div class="flex justify-end gap-2">
      <Button
        variant="secondary"
        disabled={deletingSong}
        onclick={() => (deleteConfirmOpen = false)}
      >
        {m.cancel()}
      </Button>
      <Button disabled={deletingSong} onclick={() => void deleteSong()}>
        {m.delete()}
      </Button>
    </div>
  </div>
</Drawer>
