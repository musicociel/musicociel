<script lang="ts">
  import { page } from "$app/state";
  import { onDestroy, onMount } from "svelte";
  import {
    CirclePlay,
    CirclePlus,
    Headphones,
    ListPlus,
    Settings2,
    X,
  } from "@lucide/svelte";
  import { metadata, sections } from "@musicociel/chordpro";
  import type { ChordProSong, SongMetadata } from "@musicociel/chordpro";
  import {
    markerTimeForSection,
    MultitrackEngine,
    newTrackId,
    normalizeTrackName,
    removeSectionMarker,
    upsertSectionMarker,
    type MultitrackState,
    type RecordedTake,
    type SpatialMode,
    type TrackConfig,
  } from "@musicociel/multitrack";
  import { parseSong } from "../../../../../../core/index.js";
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
  import HeaderStart from "#lib/HeaderStart.svelte";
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
    pageDirectionFromKeyboardEvent,
    sessionSnapshotUpdatedEvent,
    sessionSongActions,
    shouldIgnoreSessionShortcut,
  } from "#lib/session-state";
  import * as m from "#lib/paraglide/messages.js";
  import SongControls from "#lib/SongControls.svelte";
  import SongText from "#lib/SongText.svelte";
  import RehearsalBar from "#lib/RehearsalBar.svelte";
  import RehearsalDrawer, {
    type AudioInputOption,
    type SectionItem,
  } from "#lib/RehearsalDrawer.svelte";
  import { LocalTrackStore } from "#lib/local-tracks";
  import { sectionLabel } from "#lib/section-label";
  import { IndexedDbPublicationStore } from "#lib/storage";
  import { connectivityState } from "#lib/connectivity.svelte";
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
  let sectionFirstPages = $state<number[]>([]);
  const library = $derived(page.params.library ?? "");
  const path = $derived(page.params.path ?? "");
  let settingsOpen = $state(false);
  let globalSearchOpen = $state(false);

  const engine = new MultitrackEngine();
  let trackStore: LocalTrackStore | undefined;
  let trackBlobs: Record<string, Blob> = {};
  let mtState = $state<MultitrackState>(engine.getState());
  let rehearsalOpen = $state(false);
  let mixerOpen = $state(false);
  let followPlayback = $state(true);
  let markMode = $state(false);
  let loopDraftStart = $state<number | null>(null);
  let pendingTake = $state<RecordedTake | null>(null);
  let pendingTakeName = $state("");
  let rehearsalError = $state("");
  let audioInputs = $state<AudioInputOption[]>([]);
  let selectedDeviceId = $state("");
  let countInBeats = $state(0);
  let latencyMs = $state<number | undefined>(undefined);
  let canRecord = $state(false);
  let lastFollowedSection: number | undefined;
  let tracksLoadGeneration = 0;

  const songSectionItems = $derived.by<SectionItem[]>(() => {
    if (!source) return [];
    const list = sections(source);
    return list.map((section, position) => ({
      index: section.index,
      label: sectionLabel(section, list) || `${m.section()} ${position + 1}`,
    }));
  });
  const nextUnmarkedSection = $derived.by<SectionItem | undefined>(() => {
    const marked = new Set(
      mtState.markers.map((item) => item.position.section),
    );
    return songSectionItems.find((item) => !marked.has(item.index));
  });
  const rehearsalActiveSection = $derived(
    rehearsalOpen && followPlayback && mtState.markers.length > 0
      ? mtState.activeSection
      : undefined,
  );
  const canSelectSectionForRehearsal = $derived(
    rehearsalOpen && (markMode || mtState.markers.length > 0),
  );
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
    if (
      rehearsalOpen &&
      !mtState.recording &&
      !mtState.countingIn &&
      event.key === " "
    ) {
      if (mtState.duration > 0) {
        event.preventDefault();
        handlePlayPause();
      }
      return;
    }
    const direction = pageDirectionFromKeyboardEvent(event);
    if (songPageCount <= 1 || direction === undefined) return;
    event.preventDefault();
    changeSongPage(direction);
  }

  function getTrackStore(): LocalTrackStore {
    trackStore ??= new LocalTrackStore();
    return trackStore;
  }

  async function refreshAudioInputs() {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.enumerateDevices
    )
      return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      audioInputs = devices
        .filter((device) => device.kind === "audioinput" && device.deviceId)
        .map((device, index) => ({
          deviceId: device.deviceId,
          label: device.label || `${m.microphone()} ${index + 1}`,
        }));
    } catch {
      // Ignore device enumeration errors before mic permission
    }
  }

  async function loadLocalTracks(
    requestedLibrary: string,
    requestedPath: string,
  ) {
    const generation = ++tracksLoadGeneration;
    engine.cancelRecording();
    engine.clearTracks();
    engine.setMarkers([]);
    engine.setLoop(null);
    engine.setSpatialMode("stereo");
    trackBlobs = {};
    pendingTake = null;
    pendingTakeName = "";
    loopDraftStart = null;
    markMode = false;
    rehearsalError = "";
    latencyMs = undefined;
    lastFollowedSection = undefined;

    try {
      const loaded = await getTrackStore().loadSong(
        requestedLibrary,
        requestedPath,
      );
      if (generation !== tracksLoadGeneration) return;
      latencyMs = loaded.latencyMs;
      engine.setSpatialMode(loaded.spatialMode);
      engine.setMarkers(loaded.markers);
      if (loaded.tracks.length > 0) rehearsalOpen = true;
      for (const item of loaded.tracks) {
        if (generation !== tracksLoadGeneration) return;
        trackBlobs[item.config.id] = item.blob;
        await engine.loadTrack(item.config, item.blob);
      }
    } catch {
      // Local tracks are optional; keep song view working even if IDB fails
    }
  }

  function handlePlayPause() {
    rehearsalError = "";
    if (mtState.playing) engine.pause();
    else void engine.play();
  }

  function handleSeek(time: number) {
    engine.seek(time);
  }

  function handleSpatialModeChange(mode: SpatialMode) {
    engine.setSpatialMode(mode);
    void getTrackStore()
      .saveSpatialMode(library, path, mode)
      .catch(() => undefined);
  }

  async function handleRecordStart() {
    rehearsalError = "";
    if (!canRecord) {
      rehearsalError = m.microphoneNeedsHttps();
      return;
    }
    rehearsalOpen = true;
    const parsedTempo = Number(songMetadata.tempo);
    const bpm =
      Number.isFinite(parsedTempo) && parsedTempo >= 40 && parsedTempo <= 240
        ? parsedTempo
        : 100;
    try {
      await engine.startRecording({
        ...(selectedDeviceId ? { deviceId: selectedDeviceId } : {}),
        countInBeats,
        bpm,
        ...(latencyMs !== undefined ? { latencyMs } : {}),
      });
      void refreshAudioInputs();
    } catch {
      rehearsalError = m.microphoneError();
    }
  }

  async function handleRecordStop() {
    rehearsalError = "";
    const take = await engine.stopRecording();
    if (!take) return;
    pendingTake = take;
    pendingTakeName = m.trackDefaultName({
      number: mtState.tracks.length + 1,
    });
  }

  function handleRecordCancel() {
    engine.cancelRecording();
  }

  function handlePreviewTake() {
    if (!pendingTake) return;
    if (mtState.previewing) {
      engine.stopPreview();
      return;
    }
    void engine.previewBlob(pendingTake.blob).catch(() => {
      rehearsalError = m.audioDecodeError();
    });
  }

  async function handleSaveTake() {
    if (!pendingTake) return;
    rehearsalError = "";
    engine.stopPreview();
    const take = pendingTake;
    const config: TrackConfig = {
      id: newTrackId(),
      name: normalizeTrackName(
        pendingTakeName,
        m.trackDefaultName({ number: mtState.tracks.length + 1 }),
      ),
      gain: 1,
      pan: 0,
      mute: false,
      solo: false,
      offset: take.suggestedOffset,
    };
    pendingTake = null;
    pendingTakeName = "";
    trackBlobs[config.id] = take.blob;
    const loaded = await engine.loadTrack(config, take.blob);
    if (loaded.error) {
      rehearsalError = m.audioDecodeError();
      engine.removeTrack(config.id);
      delete trackBlobs[config.id];
      return;
    }
    await getTrackStore()
      .addTrack(library, path, config, take.blob)
      .catch(() => undefined);
  }

  function handleDiscardTake() {
    engine.stopPreview();
    pendingTake = null;
    pendingTakeName = "";
  }

  async function handleImportFiles(files: FileList) {
    rehearsalError = "";
    let count = mtState.tracks.length;
    for (const file of Array.from(files)) {
      count += 1;
      const baseName = file.name.replace(/\.[^.]+$/, "");
      const config: TrackConfig = {
        id: newTrackId(),
        name: normalizeTrackName(
          baseName,
          m.trackDefaultName({ number: count }),
        ),
        gain: 1,
        pan: 0,
        mute: false,
        solo: false,
        offset: 0,
      };
      trackBlobs[config.id] = file;
      const loaded = await engine.loadTrack(config, file);
      if (loaded.error) {
        rehearsalError = m.audioDecodeError();
        engine.removeTrack(config.id);
        delete trackBlobs[config.id];
        continue;
      }
      await getTrackStore()
        .addTrack(library, path, config, file)
        .catch(() => undefined);
    }
  }

  function handleUpdateTrack(
    id: string,
    patch: Partial<Omit<TrackConfig, "id">>,
  ) {
    const normalizedPatch =
      patch.name !== undefined
        ? {
            ...patch,
            name: normalizeTrackName(
              patch.name,
              m.trackDefaultName({ number: 1 }),
            ),
          }
        : patch;
    engine.setTrackConfig(id, normalizedPatch);
    void getTrackStore()
      .updateTrack(library, path, id, normalizedPatch)
      .catch(() => undefined);
  }

  function handleDeleteTrack(id: string) {
    engine.removeTrack(id);
    delete trackBlobs[id];
    void getTrackStore()
      .deleteTrack(library, path, id)
      .catch(() => undefined);
  }

  function handleDownloadTrack(id: string) {
    const blob = trackBlobs[id];
    const track = mtState.tracks.find((item) => item.id === id);
    if (!blob || !track) return;
    const ext = blob.type.includes("ogg")
      ? "ogg"
      : blob.type.includes("mp4")
        ? "m4a"
        : blob.type.includes("mpeg")
          ? "mp3"
          : blob.type.includes("wav")
            ? "wav"
            : "webm";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${track.name.replace(/[^\w.-]+/g, "-") || "track"}.${ext}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleLoopClick() {
    if (mtState.loop?.enabled) {
      engine.setLoop(null);
      loopDraftStart = null;
      return;
    }
    if (loopDraftStart === null) {
      loopDraftStart = mtState.currentTime;
      return;
    }
    const start = Math.min(loopDraftStart, mtState.currentTime);
    const end = Math.max(loopDraftStart, mtState.currentTime);
    loopDraftStart = null;
    if (end - start < 0.2) {
      engine.setLoop(null);
      return;
    }
    engine.setLoop({ start, end, enabled: true });
  }

  function handleSetSectionMarkerNow(sectionIndex: number) {
    const next = upsertSectionMarker(
      mtState.markers,
      sectionIndex,
      mtState.currentTime,
    );
    engine.setMarkers(next);
    void getTrackStore()
      .saveMarkers(library, path, next)
      .catch(() => undefined);
  }

  function handleClearSectionMarker(sectionIndex: number) {
    const next = removeSectionMarker(mtState.markers, sectionIndex);
    engine.setMarkers(next);
    void getTrackStore()
      .saveMarkers(library, path, next)
      .catch(() => undefined);
  }

  function handleSectionSelect(sectionIndex: number) {
    if (markMode) {
      handleSetSectionMarkerNow(sectionIndex);
      return;
    }
    const time = markerTimeForSection(mtState.markers, sectionIndex);
    if (time !== undefined) {
      engine.seek(time);
    }
  }

  function handleMarkNextSection() {
    if (!nextUnmarkedSection) return;
    handleSetSectionMarkerNow(nextUnmarkedSection.index);
  }

  function handleLatencyChange(ms: number | undefined) {
    latencyMs = ms;
    void getTrackStore()
      .saveLatencyMs(library, path, ms)
      .catch(() => undefined);
  }

  function toggleRehearsal() {
    if (rehearsalOpen) {
      engine.cancelRecording();
      engine.pause();
      markMode = false;
      rehearsalOpen = false;
    } else {
      rehearsalOpen = true;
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
      canEdit = Boolean(
        config?.superuser ||
        config?.rights.server.includes("edit") ||
        hasLibraryRight(config?.rights.libraries, requestedLibrary, "edit"),
      );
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
      source = parseSong(requestedPath, content.text);
      songMetadata = metadata(source);
      capo = capoFromInput(String(songMetadata.capo ?? 0)) ?? 0;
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
    canRecord =
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined";
    const unsubscribeMt = engine.subscribe((value) => {
      mtState = value;
    });
    void refreshAudioInputs();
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
      unsubscribeMt();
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

  onDestroy(() => {
    engine.dispose();
    void trackStore?.close().catch(() => undefined);
  });

  $effect(() => {
    if (!rehearsalOpen || !followPlayback || !mtState.playing) {
      lastFollowedSection = undefined;
      return;
    }
    const active = mtState.activeSection;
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
    void loadLocalTracks(requestedLibrary, requestedPath);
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
    <HeaderStart />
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
      icon={Headphones}
      label={m.rehearsal()}
      pressed={rehearsalOpen}
      class={`song-topbar-settings h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10 ${
        rehearsalOpen
          ? "!bg-brand-50 !text-brand-700 dark:!bg-brand-950 dark:!text-brand-200"
          : ""
      }`}
      onclick={toggleRehearsal}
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
      onDisplaySettings={toggleSettings}
      displaySettingsOpen={settingsOpen}
      onRehearsal={toggleRehearsal}
      {rehearsalOpen}
    />
  </header>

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
          editHref={canEdit
            ? `/lib/${encodeURIComponent(library)}/edit/${path.split("/").map(encodeURIComponent).join("/")}`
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
        activeSection={rehearsalActiveSection}
        onSelectSection={canSelectSectionForRehearsal
          ? handleSectionSelect
          : undefined}
        paged
        bind:page={songPage}
        bind:itemPages={sectionFirstPages}
        onPageCount={handleSongPageCount}
      />
    {/if}
  </main>

  {#if rehearsalOpen}
    <RehearsalBar
      state={mtState}
      {canRecord}
      {followPlayback}
      {markMode}
      {loopDraftStart}
      {pendingTake}
      nextSectionLabel={nextUnmarkedSection?.label}
      onPlayPause={handlePlayPause}
      onSeek={handleSeek}
      onRecordStart={() => void handleRecordStart()}
      onRecordStop={() => void handleRecordStop()}
      onRecordCancel={handleRecordCancel}
      onLoopClick={handleLoopClick}
      onToggleFollow={() => (followPlayback = !followPlayback)}
      onOpenMixer={() => (mixerOpen = true)}
      onMarkNextSection={handleMarkNextSection}
      onToggleMarkMode={() => (markMode = !markMode)}
      onPreviewTake={handlePreviewTake}
      onSaveTake={() => void handleSaveTake()}
      onDiscardTake={handleDiscardTake}
      onClose={toggleRehearsal}
    />
  {/if}
</div>

<RehearsalDrawer
  open={mixerOpen}
  songTitle={songMetadata.title ?? ""}
  state={mtState}
  {canRecord}
  error={rehearsalError}
  {audioInputs}
  {selectedDeviceId}
  {countInBeats}
  {latencyMs}
  {pendingTake}
  {pendingTakeName}
  {markMode}
  {loopDraftStart}
  sections={songSectionItems}
  onClose={() => (mixerOpen = false)}
  onPlayPause={handlePlayPause}
  onSeek={handleSeek}
  onReturnToStart={() => handleSeek(0)}
  onLoopClick={handleLoopClick}
  onSpatialModeChange={handleSpatialModeChange}
  onRecordStart={() => void handleRecordStart()}
  onRecordStop={() => void handleRecordStop()}
  onImportFiles={(files) => void handleImportFiles(files)}
  onUpdateTrack={handleUpdateTrack}
  onDeleteTrack={handleDeleteTrack}
  onDownloadTrack={handleDownloadTrack}
  onPreviewTake={handlePreviewTake}
  onSaveTake={() => void handleSaveTake()}
  onDiscardTake={handleDiscardTake}
  onPendingTakeNameChange={(name) => (pendingTakeName = name)}
  onDeviceChange={(id) => (selectedDeviceId = id)}
  onCountInChange={(beats) => (countInBeats = beats)}
  onLatencyChange={handleLatencyChange}
  onToggleMarkMode={() => (markMode = !markMode)}
  onSetSectionMarkerNow={handleSetSectionMarkerNow}
  onClearSectionMarker={handleClearSectionMarker}
  onJumpToMarker={(time) => {
    engine.seek(time);
  }}
/>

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
