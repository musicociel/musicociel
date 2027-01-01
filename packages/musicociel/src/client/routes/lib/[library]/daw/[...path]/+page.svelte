<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onDestroy, onMount, untrack } from "svelte";
  import { metadata, sections } from "@musicociel/chordpro";
  import type { ChordProSong, SongMetadata } from "@musicociel/chordpro";
  import {
    newTrackId,
    normalizeTrackName,
    removeSectionMarker,
    upsertSectionMarker,
    type MultitrackState,
    type SpatialMode,
    type TrackConfig,
  } from "@musicociel/multitrack";
  import { parseSong } from "../../../../../../core/index.js";
  import { abcAudioTransposition } from "#lib/abc";
  import { removeGeneratedScoreTrack } from "#lib/generated-score-track";
  import { abcScoreSourceFromSong } from "#lib/score-playback";
  import { getSongTransposition } from "#lib/song-transposition";
  import { libraryFileUrl, loadUiConfig } from "#lib/api";
  import {
    saveArrangementToLibrary,
    type LoadedSharedArrangement,
  } from "#lib/shared-tracks";
  import {
    cacheOnlineSongContent,
    resolveSongContent,
  } from "#lib/song-loading";
  import { sectionLabel } from "#lib/section-label";
  import { BrowserPublicationStore } from "#lib/storage";
  import { isLocalLibraryId } from "#lib/local-repositories";
  import { repositories } from "#lib/repositories";
  import * as m from "#lib/paraglide/messages.js";
  import {
    getPlaybackEngine,
    inactivePlaybackViewState,
    playbackItemMatchesSong,
    playbackNextSong,
    playbackPlayPause,
    playbackPreviousSong,
    playbackState,
    setStandaloneScorePlayback,
    standalonePlaybackKey,
    togglePlaylistLoop,
  } from "#lib/playback-controller.svelte.js";
  import {
    getSongArrangementLfsCache,
    getSongArrangementTrackStore,
    installSongArrangementGeneratedScore,
    type SongArrangementPlaybackData,
  } from "#lib/song-arrangement";
  import {
    currentSongArrangementPlaybackData,
    prepareSongArrangementPlayback,
  } from "#lib/song-playback";
  import RehearsalDrawer, {
    type AudioInputOption,
    type SectionItem,
  } from "#lib/RehearsalDrawer.svelte";

  const library = $derived(page.params.library ?? "");
  const path = $derived(page.params.path ?? "");
  let source = $state<ChordProSong>();
  let songMetadata = $state<SongMetadata>({});

  const engine = getPlaybackEngine();
  let trackBlobs: Record<string, Blob> = {};
  let trackFileNames: Record<string, string> = {};
  let sharedArrangement = $state<LoadedSharedArrangement | null>(null);
  let sharedTrackRefs: Record<
    string,
    { repoPath: string; oid?: string; size?: number }
  > = {};
  let sharedTrackIds = $state<Record<string, boolean>>({});
  let canEdit = $state(false);
  let hasUnsavedChanges = $state(false);
  let saving = $state(false);
  let uploadPercent = $state<number | null>(null);
  let saveNotice = $state("");
  let mtState = $state<MultitrackState>(engine.getState());
  let loopDraftStart = $state<number | null>(null);
  let rehearsalError = $state("");
  let audioInputs = $state<AudioInputOption[]>([]);
  let selectedDeviceId = $state("");
  let countInBeats = $state(0);
  let latencyMs = $state<number | undefined>(undefined);
  let canRecord = $state(false);
  let loadGeneration = 0;
  let scoreRenderGeneration = 0;
  let scoreRenderController:
    InstanceType<typeof window.AbortController> | undefined;
  let generatedScoreBaseConfigs: TrackConfig[] = [];
  let arrangementReady = $state(false);
  let arrangementLoading: Promise<void> = Promise.resolve();
  let metadataLoading: Promise<void> = Promise.resolve();
  const ownerKey = $derived(standalonePlaybackKey(library, path));
  const arrangementData = $derived(
    currentSongArrangementPlaybackData(library, path),
  );
  const attachedToSongPlayback = $derived(
    playbackItemMatchesSong(playbackState.item, library, path),
  );
  const playlistQueue = $derived(
    playbackState.item?.kind === "playlist-entry" &&
      playbackState.playlistActive,
  );
  const arrangementLoadIncomplete = $derived(
    playbackState.item?.key === ownerKey &&
      !playbackState.itemLoading &&
      arrangementData === undefined,
  );
  const canStartPlayback = $derived(
    !playbackItemMatchesSong(playbackState.item, library, path) ||
      arrangementLoadIncomplete,
  );
  const controlsArrangement = $derived(
    playbackState.item?.key === ownerKey && arrangementData !== undefined,
  );
  const drawerState = $derived.by<MultitrackState>(() => {
    if (controlsArrangement || attachedToSongPlayback) return mtState;
    return inactivePlaybackViewState(mtState);
  });

  function markTracksMutated() {
    hasUnsavedChanges = true;
    saveNotice = "";
  }

  const songSectionItems = $derived.by<SectionItem[]>(() => {
    if (!source) return [];
    const list = sections(source);
    return list.map((section, position) => ({
      index: section.index,
      label: sectionLabel(section, list) || `${m.section()} ${position + 1}`,
    }));
  });

  let draftSyncQueue: Promise<void> = Promise.resolve();

  function syncDraftToLocalStore(): Promise<void> {
    const run = draftSyncQueue.then(() => writeDraftToLocalStore());
    draftSyncQueue = run.catch(() => undefined);
    return run;
  }

  async function writeDraftToLocalStore() {
    if (!controlsArrangement) return;
    const store = getSongArrangementTrackStore();
    await store.clearSongDraft(library, path).catch(() => undefined);
    for (const track of mtState.tracks) {
      const blob = trackBlobs[track.id];
      if (!blob) continue;
      await store
        .addTrack(
          library,
          path,
          {
            id: track.id,
            name: track.name,
            gain: track.gain,
            pan: track.pan,
            mute: track.mute,
            solo: track.solo,
            offset: track.offset,
            ...(track.clips.length > 0 ? { clips: track.clips } : {}),
          },
          blob,
        )
        .catch(() => undefined);
    }
    await store
      .saveGeneratedTracks(
        library,
        path,
        mtState.tracks.filter((track) => track.generated === "abc-score"),
      )
      .catch(() => undefined);
    await store
      .saveMarkers(library, path, mtState.markers)
      .catch(() => undefined);
  }

  async function refreshAudioInputs() {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.enumerateDevices
    ) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices
        .filter((device) => device.kind === "audioinput")
        .map((device, index) => ({
          deviceId: device.deviceId,
          label: device.label.trim() || `${m.microphone()} ${index + 1}`,
        }));
      audioInputs = inputs;
    } catch {
      // Ignore enumeration errors before permission is granted
    }
  }

  async function loadSongMetadata(
    requestedLibrary: string,
    requestedPath: string,
    generation: number,
  ) {
    source = undefined;
    songMetadata = {};
    try {
      if (isLocalLibraryId(requestedLibrary)) {
        const backend = await repositories.get(requestedLibrary);
        if (!backend || generation !== loadGeneration) return;
        const text = await backend.readText(requestedPath);
        if (generation !== loadGeneration) return;
        const parsed = parseSong(requestedPath, text);
        source = parsed;
        songMetadata = metadata(parsed);
        return;
      }
      await loadUiConfig();
      const store = new BrowserPublicationStore(requestedLibrary);
      const response = await fetch(
        libraryFileUrl(requestedLibrary, requestedPath),
        { cache: "no-store" },
      ).catch(() => undefined);
      if (generation !== loadGeneration) return;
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
      const parsed = parseSong(requestedPath, content.text);
      source = parsed;
      songMetadata = metadata(parsed);
    } catch {
      // Song metadata is optional for the DAW; tracks still load from IndexedDB
    }
  }

  async function syncGeneratedScoreTrack() {
    const generation = ++scoreRenderGeneration;
    scoreRenderController?.abort();
    const controller = new window.AbortController();
    scoreRenderController = controller;
    if (
      !arrangementReady ||
      playbackState.item?.key !== ownerKey ||
      !currentSongArrangementPlaybackData(library, path) ||
      !source
    ) {
      return;
    }
    const abcSource = abcScoreSourceFromSong(source);
    if (!abcSource) {
      removeGeneratedScoreTrack(engine);
      setStandaloneScorePlayback(ownerKey, "", undefined);
      return;
    }
    const audioTransposition = abcAudioTransposition(
      songMetadata.key,
      undefined,
      getSongTransposition(library, path),
    );
    const scoreKey = `${audioTransposition}\n${abcSource}`;
    if (
      playbackState.scoreKey === scoreKey &&
      playbackState.scoreTimeline !== undefined
    ) {
      scoreRenderController = undefined;
      return;
    }
    try {
      const rendered = await installSongArrangementGeneratedScore({
        engine,
        source,
        audioTransposition,
        signal: controller.signal,
        baseConfigs: generatedScoreBaseConfigs,
      });
      if (generation === scoreRenderGeneration) {
        setStandaloneScorePlayback(
          ownerKey,
          rendered.timeline ? scoreKey : "",
          rendered.timeline,
        );
      }
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      // The generated mixer track carries the load error state.
    } finally {
      if (generation === scoreRenderGeneration) {
        scoreRenderController = undefined;
      }
    }
  }

  function applyArrangementPlaybackData(data: SongArrangementPlaybackData) {
    trackBlobs = data.trackBlobs;
    trackFileNames = data.trackFileNames;
    sharedArrangement = data.sharedArrangement;
    sharedTrackRefs = data.sharedTrackRefs;
    sharedTrackIds = data.sharedTrackIds;
    generatedScoreBaseConfigs = data.generatedScoreBaseConfigs;
    canEdit = data.canEdit;
    hasUnsavedChanges = data.hasLocalDraft;
    latencyMs = data.latencyMs;
    arrangementReady = true;
    if (data.trackLoadErrors > 0) rehearsalError = m.audioDecodeError();
  }

  async function preparePlayback(
    options: {
      force?: boolean;
      autoplay?: boolean;
      reload?: boolean;
    } = {},
    generation?: number,
  ) {
    const targetLibrary = library;
    const targetPath = path;
    const targetMetadataLoading = metadataLoading;
    const result = await prepareSongArrangementPlayback({
      library: targetLibrary,
      path: targetPath,
      title: songMetadata.title ?? targetPath.split("/").at(-1) ?? targetPath,
      returnHref: resolve("/lib/[library]/daw/[...path]", {
        library: targetLibrary,
        path: targetPath,
      }),
      getScore: async () => {
        await targetMetadataLoading;
        return {
          source:
            library === targetLibrary && path === targetPath
              ? source
              : undefined,
          audioTransposition: abcAudioTransposition(
            songMetadata.key,
            undefined,
            getSongTransposition(targetLibrary, targetPath),
          ),
        };
      },
      ...(options.force !== undefined ? { force: options.force } : {}),
      ...(options.autoplay !== undefined ? { autoplay: options.autoplay } : {}),
      ...(options.reload !== undefined ? { reload: options.reload } : {}),
    });
    if (generation !== undefined && generation !== loadGeneration) {
      return result;
    }
    if (result === "started" || result === "attached") {
      const data = currentSongArrangementPlaybackData(library, path);
      if (data) applyArrangementPlaybackData(data);
    } else {
      arrangementReady = true;
    }
    return result;
  }

  async function loadPlaybackArrangement(
    requestedLibrary: string,
    requestedPath: string,
    generation: number,
  ) {
    arrangementReady = false;
    sharedArrangement = null;
    sharedTrackRefs = {};
    sharedTrackIds = {};
    trackBlobs = {};
    trackFileNames = {};
    generatedScoreBaseConfigs = [];
    hasUnsavedChanges = false;
    saveNotice = "";
    rehearsalError = "";
    latencyMs = undefined;
    loopDraftStart = null;
    if (!requestedLibrary || !requestedPath) return;
    await preparePlayback({}, generation);
  }

  async function ensureEditableArrangement(): Promise<boolean> {
    if (currentSongArrangementPlaybackData(library, path)) return true;
    const result = await preparePlayback({
      force: true,
      autoplay: false,
      reload: arrangementLoadIncomplete,
    });
    return (
      (result === "started" || result === "attached") &&
      Boolean(currentSongArrangementPlaybackData(library, path))
    );
  }

  function handlePlayPause() {
    rehearsalError = "";
    if (
      playbackItemMatchesSong(playbackState.item, library, path) &&
      !arrangementLoadIncomplete
    ) {
      playbackPlayPause();
      return;
    }
    void preparePlayback({
      force: true,
      autoplay: true,
      reload: arrangementLoadIncomplete,
    }).then((result) => {
      if (result !== "started" && result !== "attached") {
        rehearsalError = m.audioDecodeError();
      }
    });
  }

  function handleSeek(time: number) {
    engine.seek(time);
  }

  function handleSpatialModeChange(mode: SpatialMode) {
    if (!controlsArrangement) return;
    engine.setSpatialMode(mode);
    void getSongArrangementTrackStore()
      .saveSpatialMode(library, path, mode)
      .catch(() => undefined);
  }

  async function handleRecordStart() {
    rehearsalError = "";
    if (!canRecord) {
      rehearsalError = m.microphoneNeedsHttps();
      return;
    }
    if (!(await ensureEditableArrangement())) {
      rehearsalError = m.audioDecodeError();
      return;
    }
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
    if (!take || !controlsArrangement) return;
    const config: TrackConfig = {
      id: newTrackId(),
      name: normalizeTrackName(
        "",
        m.trackDefaultName({ number: mtState.tracks.length + 1 }),
      ),
      gain: 1,
      pan: 0,
      mute: false,
      solo: false,
      offset: take.suggestedOffset,
    };
    trackBlobs[config.id] = take.blob;
    const loaded = await engine.loadTrack(config, take.blob);
    if (loaded.error) {
      rehearsalError = m.audioDecodeError();
      engine.removeTrack(config.id);
      delete trackBlobs[config.id];
      return;
    }
    markTracksMutated();
    await syncDraftToLocalStore();
  }

  async function handleImportFiles(files: FileList) {
    const importedFiles = Array.from(files);
    await arrangementLoading;
    rehearsalError = "";
    if (!(await ensureEditableArrangement())) {
      rehearsalError = m.audioDecodeError();
      return;
    }
    let count = mtState.tracks.length;
    let addedAny = false;
    for (const file of importedFiles) {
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
      trackFileNames[config.id] = file.name;
      const loaded = await engine.loadTrack(config, file);
      if (loaded.error) {
        rehearsalError = m.audioDecodeError();
        engine.removeTrack(config.id);
        delete trackBlobs[config.id];
        delete trackFileNames[config.id];
        continue;
      }
      addedAny = true;
    }
    if (addedAny) {
      markTracksMutated();
      await syncDraftToLocalStore();
    }
  }

  function handleUpdateTrack(
    id: string,
    patch: Partial<Omit<TrackConfig, "id">>,
  ) {
    if (!controlsArrangement) return;
    const existing = mtState.tracks.find((track) => track.id === id);
    if (existing?.generated !== undefined && patch.clips !== undefined) return;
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
    const affectsShared =
      "name" in normalizedPatch ||
      "gain" in normalizedPatch ||
      "pan" in normalizedPatch ||
      "offset" in normalizedPatch ||
      "clips" in normalizedPatch ||
      "mute" in normalizedPatch ||
      "solo" in normalizedPatch;
    if (affectsShared) {
      markTracksMutated();
      void syncDraftToLocalStore();
    } else if (existing?.generated !== undefined) {
      void syncDraftToLocalStore();
    } else {
      void getSongArrangementTrackStore()
        .updateTrack(library, path, id, normalizedPatch)
        .catch(() => undefined);
    }
  }

  function handleDeleteTrack(id: string) {
    if (!controlsArrangement) return;
    if (mtState.tracks.find((track) => track.id === id)?.generated) return;
    engine.removeTrack(id);
    delete trackBlobs[id];
    delete trackFileNames[id];
    markTracksMutated();
    void syncDraftToLocalStore();
  }

  async function handleSaveToLibrary() {
    if (!canEdit || saving || !controlsArrangement) return;
    saving = true;
    uploadPercent = null;
    rehearsalError = "";
    saveNotice = "";
    try {
      const tracksToSave = mtState.tracks
        .map((track) => {
          const blob = trackBlobs[track.id];
          if (!blob) return undefined;
          const ref = sharedTrackRefs[track.id];
          const hasCustomClips =
            track.clips.length > 0 &&
            !(
              track.clips.length === 1 &&
              track.clips[0]!.trimStart === 0 &&
              Math.abs(track.clips[0]!.start - track.offset) < 0.001 &&
              track.duration > 0 &&
              Math.abs(track.clips[0]!.duration - track.duration) < 0.002
            );
          return {
            config: {
              id: track.id,
              name: track.name,
              gain: track.gain,
              pan: track.pan,
              mute: track.mute,
              solo: track.solo,
              offset: track.offset,
              ...(hasCustomClips ? { clips: track.clips } : {}),
            } satisfies TrackConfig,
            blob,
            ...(trackFileNames[track.id]
              ? { fileName: trackFileNames[track.id] }
              : {}),
            ...(ref
              ? {
                  existingRepoPath: ref.repoPath,
                  ...(ref.oid ? { existingOid: ref.oid } : {}),
                  ...(ref.size !== undefined ? { existingSize: ref.size } : {}),
                }
              : {}),
          };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));

      const result = await saveArrangementToLibrary({
        library,
        songPath: path,
        existing: sharedArrangement,
        tracks: tracksToSave,
        generatedTracks: mtState.tracks.filter(
          (track) => track.generated === "abc-score",
        ),
        markers: mtState.markers,
        cache: getSongArrangementLfsCache(),
        onProgress: (progress) => {
          if (progress.totalBytes > 0) {
            uploadPercent = Math.min(
              100,
              Math.round((progress.loadedBytes / progress.totalBytes) * 100),
            );
          }
        },
      });
      sharedArrangement = result.arrangement;
      const nextRefs: typeof sharedTrackRefs = {};
      const nextIds: Record<string, boolean> = {};
      for (const item of result.arrangement.tracks) {
        nextRefs[item.config.id] = {
          repoPath: item.repoPath,
          ...(item.oid ? { oid: item.oid } : {}),
          ...(item.size !== undefined ? { size: item.size } : {}),
        };
        nextIds[item.config.id] = true;
      }
      sharedTrackRefs = nextRefs;
      sharedTrackIds = nextIds;
      const playbackData = currentSongArrangementPlaybackData(library, path);
      if (playbackData) {
        playbackData.sharedArrangement = result.arrangement;
        playbackData.sharedTrackRefs = nextRefs;
        playbackData.sharedTrackIds = nextIds;
        playbackData.hasLocalDraft = false;
      }
      await getSongArrangementTrackStore()
        .clearSongDraft(library, path)
        .catch(() => undefined);
      hasUnsavedChanges = false;
      saveNotice = m.savedToLibrary();
    } catch (error) {
      rehearsalError =
        error instanceof Error && error.message
          ? error.message
          : m.saveArrangementError();
    } finally {
      saving = false;
      uploadPercent = null;
    }
  }

  async function handleDiscardChanges() {
    if (saving || !controlsArrangement) return;
    await getSongArrangementTrackStore()
      .clearSongDraft(library, path)
      .catch(() => undefined);
    hasUnsavedChanges = false;
    await preparePlayback({ force: true, reload: true });
    void syncGeneratedScoreTrack();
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
    if (end - start < 0.25) return;
    engine.setLoop({ start, end, enabled: true });
  }

  function handleLatencyChange(nextLatency: number | undefined) {
    if (!controlsArrangement) return;
    latencyMs = nextLatency;
    void getSongArrangementTrackStore()
      .saveLatencyMs(library, path, nextLatency)
      .catch(() => undefined);
  }

  function handleSetSectionMarkerNow(section: number) {
    if (!controlsArrangement) return;
    const updated = upsertSectionMarker(
      mtState.markers,
      section,
      mtState.currentTime,
    );
    engine.setMarkers(updated);
    markTracksMutated();
    void syncDraftToLocalStore();
  }

  function handleClearSectionMarker(section: number) {
    if (!controlsArrangement) return;
    const updated = removeSectionMarker(mtState.markers, section);
    engine.setMarkers(updated);
    markTracksMutated();
    void syncDraftToLocalStore();
  }

  const unsubscribeEngine = engine.subscribe((next) => {
    mtState = next;
  });

  onMount(() => {
    canRecord =
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined";
    void refreshAudioInputs();
  });

  onDestroy(() => {
    unsubscribeEngine();
    if (engine.getState().recording || engine.getState().countingIn) {
      engine.cancelRecording();
    }
  });

  $effect(() => {
    const title = songMetadata.title;
    if (!title || playbackState.item?.key !== ownerKey) return;
    if (playbackState.item.title !== title) void preparePlayback({});
  });

  $effect(() => {
    if (library && path) {
      const generation = ++loadGeneration;
      metadataLoading = loadSongMetadata(library, path, generation);
      arrangementLoading = untrack(() =>
        loadPlaybackArrangement(library, path, generation),
      ).catch(() => undefined);
      void Promise.all([metadataLoading, arrangementLoading]).then(() => {
        if (generation === loadGeneration) void syncGeneratedScoreTrack();
      });
    }
  });
</script>

<svelte:head>
  <title>
    {songMetadata.title ? `${songMetadata.title} — ${m.mixer()}` : m.mixer()}
  </title>
</svelte:head>

<RehearsalDrawer
  open={true}
  songTitle={songMetadata.title ?? ""}
  state={drawerState}
  {canRecord}
  error={rehearsalError}
  {audioInputs}
  {selectedDeviceId}
  {countInBeats}
  {latencyMs}
  markMode={false}
  {loopDraftStart}
  sections={songSectionItems}
  canSaveToLibrary={canEdit && controlsArrangement}
  {hasUnsavedChanges}
  {saving}
  {uploadPercent}
  {saveNotice}
  {sharedTrackIds}
  getWaveformEnvelope={(id, trimStartSec, durationSec, columnCount) =>
    engine.getTrackWaveformEnvelope(id, trimStartSec, durationSec, columnCount)}
  closeHref={resolve("/lib/[library]/song/[...path]", { library, path })}
  markModeHref={resolve("/lib/[library]/song/[...path]#mark=1", {
    library,
    path,
  })}
  onClose={() =>
    void goto(resolve("/lib/[library]/song/[...path]", { library, path }))}
  playlistQueue={playlistQueue && attachedToSongPlayback}
  playlistLoop={playbackState.playlistLoop}
  {canStartPlayback}
  onPreviousSong={() => void playbackPreviousSong()}
  onNextSong={() => void playbackNextSong()}
  onTogglePlaylistLoop={togglePlaylistLoop}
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
  onDeviceChange={(id) => (selectedDeviceId = id)}
  onCountInChange={(beats) => (countInBeats = beats)}
  onLatencyChange={handleLatencyChange}
  onSetSectionMarkerNow={handleSetSectionMarkerNow}
  onClearSectionMarker={handleClearSectionMarker}
  onJumpToMarker={(time) => {
    engine.seek(time);
  }}
  onSaveToLibrary={() => void handleSaveToLibrary()}
  onDiscardChanges={() => void handleDiscardChanges()}
/>
