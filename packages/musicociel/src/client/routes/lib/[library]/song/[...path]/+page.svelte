<script lang="ts">
  import { storeChordNameStyle, storedChordNameStyle } from "#lib/chord-style";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onDestroy, onMount } from "svelte";
  import { Headphones, Settings2, X } from "@lucide/svelte";
  import { metadata } from "@musicociel/chordpro";
  import type { ChordProSong, SongMetadata } from "@musicociel/chordpro";
  import { parseArrangement } from "@musicociel/format";
  import {
    classifyMusicociel,
    parseSong,
  } from "../../../../../../core/index.js";
  import {
    ArrangementResolutionFailure,
    isMusicocielPath,
    loadLibrarySong,
  } from "#lib/arrangement";
  import {
    hasLibraryRight,
    libraryFileUrl,
    loadApiConfig,
    loadUiConfig,
  } from "#lib/api";
  import {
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
  import SongHeaderIdentity from "#lib/SongHeaderIdentity.svelte";
  import {
    hasKeyboardModifiers,
    hasOpenKeyboardOverlay,
    pageDirectionFromKeyboardEvent,
    shouldIgnoreSessionShortcut,
  } from "#lib/session-state";
  import * as m from "#lib/paraglide/messages.js";
  import SongControls from "#lib/SongControls.svelte";
  import SongText from "#lib/SongText.svelte";
  import RehearsalBar from "#lib/RehearsalBar.svelte";
  import { BrowserPublicationStore } from "#lib/storage";
  import {
    RepositoryAccessError,
    RepositoryConflictError,
  } from "@musicociel/repository";
  import { isLocalLibraryId, localRepositories } from "#lib/local-repositories";
  import { repositories } from "#lib/repositories";
  import { connectivityState } from "#lib/connectivity.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import CopyToLibraryDrawer from "#lib/ui/CopyToLibraryDrawer.svelte";
  import DownloadDialog from "#lib/ui/DownloadDialog.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";
  import { createRehearsal } from "./rehearsal.svelte";
  import CurrentListActions from "./CurrentListActions.svelte";
  import { useReturnToParent } from "../../../../return-to-parent.js";
  import { libraryFileParentHref } from "../../../../library-routes.js";
  let source = $state<ChordProSong>();
  let songMetadata = $state<SongMetadata>({});
  let loading = $state(true);
  let error = $state("");
  let canEdit = $state(false);
  let baseCommit = $state("");
  let deleteConfirmOpen = $state(false);
  let deletingSong = $state(false);
  let copyOpen = $state(false);
  let downloadOpen = $state(false);
  let transferMessage = $state("");
  let editTarget = $state<{ library: string; path: string }>();
  let arrangementError = $state<
    { code: string; reference?: string } | undefined
  >();

  let showChords = $state(true);
  let chordNames = $state<ChordNameStyle>("source");
  let semitones = $state(0);
  let capo = $state(0);
  let fontSize = $state(24);
  let songPage = $state(0);
  let songPageCount = $state(1);
  let sectionFirstPages = $state<number[]>([]);
  const library = $derived(page.params.library ?? "");
  const path = $derived(page.params.path ?? "");
  let settingsOpen = $state(false);
  let globalSearchOpen = $state(false);
  const rehearsal = createRehearsal({
    get library() {
      return library;
    },
    get path() {
      return path;
    },
    get source() {
      return source;
    },
    get tempo() {
      return songMetadata.tempo;
    },
  });
  let lastFollowedSection: number | undefined;
  const returnToLibrary = useReturnToParent("/lib/[library]/[...folder]", () =>
    libraryFileParentHref(library, path),
  );

  let loadGeneration = 0;
  let rootText = "";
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
    if (
      rehearsal.open &&
      !rehearsal.state.recording &&
      !rehearsal.state.countingIn &&
      event.key === " "
    ) {
      if (rehearsal.state.duration > 0) {
        event.preventDefault();
        rehearsal.playPause();
      }
      return;
    }
    const direction = pageDirectionFromKeyboardEvent(event);
    if (songPageCount <= 1 || direction === undefined) return;
    event.preventDefault();
    changeSongPage(direction);
  }

  interface LoadedSongForView {
    text: string;
    format?: "chordpro" | "opensong";
    contentPath: string;
    leafLibrary?: string;
    leafPath?: string;
    title?: string;
    key?: string;
    capo?: number;
  }

  /**
   * Resolves `.musicociel` arrangements to their effective song content.
   * Returns undefined when the file is a setlist (after redirecting to the
   * setlist route, replacing the wrong route in history).
   */
  async function loadSongForView(
    requestedLibrary: string,
    requestedPath: string,
    text: string,
  ): Promise<LoadedSongForView | undefined> {
    if (!isMusicocielPath(requestedPath)) {
      return {
        text,
        contentPath: requestedPath,
        leafLibrary: requestedLibrary,
        leafPath: requestedPath,
      };
    }
    const kind = classifyMusicociel(text);
    if (kind === "setlist") {
      await goto(
        resolve("/lib/[library]/setlist/[...path]", {
          library: requestedLibrary,
          path: requestedPath,
        }),
        { replaceState: true },
      );
      return undefined;
    }
    if (kind !== "arrangement") throw new Error("Invalid musicociel file");
    const loaded = await loadLibrarySong(requestedLibrary, requestedPath, {
      text,
    });
    const leaf = loaded.arrangement?.song;
    return {
      text: loaded.text,
      ...(loaded.format ? { format: loaded.format } : {}),
      contentPath: loaded.contentPath,
      ...(leaf?.kind === "file"
        ? { leafLibrary: leaf.ref.library, leafPath: leaf.ref.path }
        : {}),
      ...(loaded.title !== undefined ? { title: loaded.title } : {}),
      ...(loaded.key !== undefined ? { key: loaded.key } : {}),
      ...(loaded.capo !== undefined ? { capo: loaded.capo } : {}),
    };
  }

  function applyArrangementOverrides(loaded: LoadedSongForView) {
    if (loaded.title !== undefined) songMetadata.title = loaded.title;
    if (loaded.key !== undefined) songMetadata.key = loaded.key;
  }

  function arrangementTitleFallback(text: string): string | undefined {
    try {
      return parseArrangement(text).title?.trim() || undefined;
    } catch {
      return undefined;
    }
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
    editTarget = undefined;
    arrangementError = undefined;
    if (isLocalLibraryId(requestedLibrary)) {
      try {
        await localRepositories.init();
        const backend = localRepositories.get(requestedLibrary);
        if (!backend) throw new SongNotFoundError();
        const text = await backend.readText(requestedPath);
        if (generation !== loadGeneration) return;
        canEdit = backend.access === "write" || backend.kind === "local-files";
        baseCommit = "local";
        rootText = text;
        const loaded = await loadSongForView(
          requestedLibrary,
          requestedPath,
          text,
        );
        if (!loaded) return;
        if (generation !== loadGeneration) return;
        // Edit target is independent of parse success: even a broken song
        // file must stay editable so users can fix it.
        editTarget =
          loaded.leafLibrary && loaded.leafPath
            ? { library: loaded.leafLibrary, path: loaded.leafPath }
            : undefined;
        source = parseSong(loaded.contentPath, loaded.text, loaded.format);
        songMetadata = metadata(source);
        applyArrangementOverrides(loaded);
        capo =
          loaded.capo ?? capoFromInput(String(songMetadata.capo ?? 0)) ?? 0;
        const savedMode = localStorage.getItem("musicociel.songMode");
        showChords = savedMode !== "lyrics";
        semitones = 0;
        const savedFontSize = localStorage.getItem("musicociel.fontSize");
        fontSize = songFontSizeFromStorage(
          savedFontSize,
          defaultSongFontSize(window.innerWidth),
        );
      } catch (cause) {
        if (generation === loadGeneration) {
          console.error("song load failed", cause);
          if (cause instanceof ArrangementResolutionFailure) {
            arrangementError = {
              code: cause.resolution.code,
              ...(cause.resolution.ref
                ? { reference: cause.resolution.ref.path }
                : {}),
            };
            // The banner is the error display for broken arrangements:
            // no redundant generic error pill, and keep the arrangement
            // title in the header when it is still parseable.
            const fallbackTitle = arrangementTitleFallback(rootText);
            if (fallbackTitle) songMetadata = { title: fallbackTitle };
          }
          error =
            cause instanceof ArrangementResolutionFailure
              ? ""
              : cause instanceof SongNotFoundError
                ? m.songNoLongerExists()
                : m.error();
        }
      } finally {
        if (generation === loadGeneration) {
          loadController = undefined;
          loading = false;
        }
      }
      return;
    }
    const store = new BrowserPublicationStore(requestedLibrary);
    try {
      await loadUiConfig();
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
      canEdit = Boolean(
        config?.superuser ||
        config?.rights.server.includes("edit") ||
        hasLibraryRight(config?.rights.libraries, requestedLibrary, "edit"),
      );
      baseCommit =
        response?.headers.get("etag")?.replace(/^"|"$/g, "") ??
        (await store.getMeta("head")) ??
        "";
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
      rootText = content.text;
      const loaded = await loadSongForView(
        requestedLibrary,
        requestedPath,
        content.text,
      );
      if (!loaded) return;
      if (generation !== loadGeneration) return;
      editTarget =
        loaded.leafLibrary && loaded.leafPath
          ? { library: loaded.leafLibrary, path: loaded.leafPath }
          : undefined;
      source = parseSong(loaded.contentPath, loaded.text, loaded.format);
      songMetadata = metadata(source);
      applyArrangementOverrides(loaded);
      capo = loaded.capo ?? capoFromInput(String(songMetadata.capo ?? 0)) ?? 0;
      const savedMode = localStorage.getItem("musicociel.songMode");
      showChords = savedMode !== "lyrics";
      semitones = 0;
      const savedFontSize = localStorage.getItem("musicociel.fontSize");
      fontSize = songFontSizeFromStorage(
        savedFontSize,
        defaultSongFontSize(window.innerWidth),
      );
    } catch (cause) {
      if (generation === loadGeneration) {
        console.error("song load failed", cause);
        if (cause instanceof ArrangementResolutionFailure) {
          arrangementError = {
            code: cause.resolution.code,
            ...(cause.resolution.ref
              ? { reference: cause.resolution.ref.path }
              : {}),
          };
          const fallbackTitle = arrangementTitleFallback(rootText);
          if (fallbackTitle) songMetadata = { title: fallbackTitle };
        }
        error =
          cause instanceof ArrangementResolutionFailure
            ? ""
            : cause instanceof SongNotFoundError
              ? m.songNoLongerExists()
              : m.error();
      }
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
    storeChordNameStyle(value);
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
    if (!isLocalLibraryId(library) && !baseCommit) {
      error = m.error();
      return;
    }
    error = "";
    deleteConfirmOpen = true;
  }

  async function deleteSong() {
    if (!canEdit || (!isLocalLibraryId(library) && !baseCommit) || deletingSong)
      return;
    deleteConfirmOpen = false;
    deletingSong = true;
    error = "";
    try {
      await repositories.init();
      const backend = await repositories.get(library, {
        access: canEdit ? "write" : "read",
      });
      if (!backend || !backend.capabilities.delete) {
        error = m.forbidden();
        return;
      }
      await backend.delete(
        path,
        baseCommit ? { expectedHead: baseCommit } : undefined,
      );
      await goto(resolve("/"));
    } catch (cause) {
      if (cause instanceof RepositoryConflictError) {
        error = m.conflict();
      } else if (cause instanceof RepositoryAccessError) {
        error = m.forbidden();
      } else if (cause instanceof Error && cause.message.includes("(404)")) {
        error = m.songNoLongerExists();
      } else {
        error = m.error();
      }
    } finally {
      deletingSong = false;
    }
  }

  async function pickMissingLeadsheetFile() {
    const opened = await localRepositories.pickAndOpenFiles();
    if (!opened.length) return;
    arrangementError = undefined;
    await load(library, path);
  }

  async function openArrangementFolder() {
    const opened = await localRepositories.pickAndOpenFolder();
    if (!opened) return;
    const fileName = path.split("/").at(-1) ?? path;
    const files = await opened.backend.list().catch(() => []);
    const match = files.find(
      (file) => file.path.split("/").at(-1) === fileName,
    );
    if (match) {
      await goto(
        resolve("/lib/[library]/song/[...path]", {
          library: opened.id,
          path: match.path,
        }),
      );
    }
  }

  onMount(() => {
    settingsOpen = localStorage.getItem("musicociel.settingsOpen") === "true";
    chordNames = storedChordNameStyle();
    return rehearsal.mount();
  });

  onDestroy(rehearsal.destroy);

  $effect(() => {
    if (
      !rehearsal.open ||
      !rehearsal.followPlayback ||
      !rehearsal.state.playing
    ) {
      lastFollowedSection = undefined;
      return;
    }
    const active = rehearsal.state.activeSection;
    if (active === undefined || active === lastFollowedSection) return;
    lastFollowedSection = active;
    const targetPage = sectionFirstPages[active];
    if (targetPage !== undefined && targetPage !== songPage) {
      songPage = targetPage;
    }
  });

  $effect(() => {
    const requestedLibrary = library;
    const requestedPath = path;
    if (!requestedLibrary || !requestedPath) return;
    void load(requestedLibrary, requestedPath);
    void rehearsal.load(requestedLibrary, requestedPath);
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
  <PageHeader
    class="song-topbar sm:gap-2 sm:px-3"
    start={{ onBack: returnToLibrary }}
  >
    <SongHeaderIdentity
      title={songMetadata.title ?? path.split("/").at(-1) ?? path}
      song={source}
      artist={songMetadata.artist}
      songKey={currentKey}
      {capo}
    />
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
    <CurrentListActions
      {library}
      {path}
      metadata={songMetadata}
      {baseCommit}
      {loading}
      {error}
      onError={(value) => (error = value)}
    />
    <IconButton
      icon={Headphones}
      label={m.rehearsal()}
      pressed={rehearsal.open}
      class={`song-topbar-settings h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10 ${
        rehearsal.open
          ? "!bg-brand-50 !text-brand-700 dark:!bg-brand-950 dark:!text-brand-200"
          : ""
      }`}
      onclick={rehearsal.toggle}
    />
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
      onDownload={() => (downloadOpen = true)}
      onCopyToLibrary={() => {
        transferMessage = "";
        copyOpen = true;
      }}
      onDisplaySettings={toggleSettings}
      displaySettingsOpen={settingsOpen}
      onRehearsal={rehearsal.toggle}
      rehearsalOpen={rehearsal.open}
    />
  </PageHeader>

  {#if transferMessage}
    <p
      class="shrink-0 bg-emerald-50 px-3 py-1.5 text-center text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
      role="status"
    >
      {transferMessage}
    </p>
  {/if}

  {#if arrangementError}
    <div
      class="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-center text-xs font-medium text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100"
      role="alert"
    >
      <span>
        {arrangementError.reference
          ? m.arrangementMissingReference({
              reference: arrangementError.reference,
            })
          : m.arrangementMissingLeadsheet()}
      </span>
      {#if isLocalLibraryId(library)}
        <button
          type="button"
          class="rounded-lg border border-amber-300 px-2 py-1 font-semibold hover:bg-amber-100 dark:border-amber-800 dark:hover:bg-amber-900"
          onclick={() => void pickMissingLeadsheetFile()}
        >
          {m.openLocalFile()}
        </button>
        <button
          type="button"
          class="rounded-lg border border-amber-300 px-2 py-1 font-semibold hover:bg-amber-100 dark:border-amber-800 dark:hover:bg-amber-900"
          onclick={() => void openArrangementFolder()}
        >
          {m.openFolder()}
        </button>
      {/if}
    </div>
  {/if}

  {#if downloadOpen}
    <DownloadDialog {library} {path} onClose={() => (downloadOpen = false)} />
  {/if}

  <CopyToLibraryDrawer
    open={copyOpen}
    sourceLibrary={library}
    sourcePath={path}
    onClose={() => (copyOpen = false)}
    onCopied={(target) => {
      transferMessage = m.copiedToLibrary({ library: target });
    }}
  />

  <GlobalSearch showTrigger={false} bind:open={globalSearchOpen} />

  {#if settingsOpen}
    <section
      class="z-10 flex shrink-0 items-start gap-2 border-b border-neutral-200 bg-white px-3 py-0 sm:py-1 dark:border-neutral-800 dark:bg-neutral-900 md:px-4 md:py-2"
      id="song-settings"
      data-song-controls
    >
      <div class="min-w-0 flex-1">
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
          editHref={canEdit && editTarget
            ? `/lib/${encodeURIComponent(editTarget.library)}/edit/${editTarget.path.split("/").map(encodeURIComponent).join("/")}`
            : undefined}
          onModeChange={changeMode}
          onChordNamesChange={changeChordNames}
          onTransposeChange={changeTranspose}
          onCapoChange={changeCapo}
          onFontSizeChange={changeFontSize}
        />
      </div>
      <IconButton
        icon={X}
        label={m.hideDisplaySettings()}
        class="h-8 min-h-8 w-8 min-w-8 shrink-0"
        onclick={toggleSettings}
      />
    </section>
  {/if}

  <main
    id="song-content"
    class="relative min-h-0 flex-1 overflow-auto overscroll-contain"
    tabindex="-1"
  >
    <StatusOverlay loadingText={m.loading()} {loading} {error} />
    {#if source}
      <SongText
        song={source}
        {showChords}
        sourceKey={songMetadata.key}
        {semitones}
        {capo}
        displayNotation={notationForChordNameStyle(chordNames)}
        {fontSize}
        activeSection={rehearsal.activeSection}
        onSelectSection={rehearsal.canSelectSection
          ? rehearsal.selectSection
          : undefined}
        paged
        bind:page={songPage}
        bind:itemPages={sectionFirstPages}
        onPageCount={handleSongPageCount}
      />
    {/if}
  </main>

  {#if rehearsal.open}
    <RehearsalBar
      state={rehearsal.state}
      canRecord={rehearsal.canRecord}
      followPlayback={rehearsal.followPlayback}
      markMode={rehearsal.markMode}
      loopDraftStart={rehearsal.loopDraftStart}
      nextSectionLabel={rehearsal.nextUnmarkedSection?.label}
      onPlayPause={rehearsal.playPause}
      onSeek={rehearsal.seek}
      onRecordStart={() => void rehearsal.recordStart()}
      onRecordStop={() => void rehearsal.recordStop()}
      onRecordCancel={rehearsal.recordCancel}
      onLoopClick={rehearsal.loopClick}
      onToggleFollow={rehearsal.toggleFollow}
      onOpenMixer={() =>
        void goto(resolve("/lib/[library]/daw/[...path]", { library, path }))}
      onMarkNextSection={rehearsal.markNextSection}
      onToggleMarkMode={rehearsal.toggleMarkMode}
      onClose={rehearsal.toggle}
    />
  {/if}
</div>

{#if deleteConfirmOpen}
  <ConfirmDialog
    cancelLabel={m.cancel()}
    title={m.deleteSong()}
    message={m.confirmDeleteSong()}
    confirmLabel={m.delete()}
    busy={deletingSong}
    onConfirm={() => void deleteSong()}
    onCancel={() => (deleteConfirmOpen = false)}
  />
{/if}
