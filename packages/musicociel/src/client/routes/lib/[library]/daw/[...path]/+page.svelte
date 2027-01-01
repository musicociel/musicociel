<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onDestroy, onMount } from "svelte";
  import { metadata, sections } from "@musicociel/chordpro";
  import type { ChordProSong, SongMetadata } from "@musicociel/chordpro";
  import {
    MultitrackEngine,
    newTrackId,
    normalizeTrackName,
    removeSectionMarker,
    upsertSectionMarker,
    type MultitrackState,
    type SpatialMode,
    type TrackConfig,
  } from "@musicociel/multitrack";
  import { LfsBlobCache } from "@musicociel/git-lfs/client";
  import { parseSong } from "../../../../../../core/index.js";
  import { abcAudioTransposition } from "#lib/abc";
  import {
    installGeneratedScoreTrack,
    removeGeneratedScoreTrack,
  } from "#lib/generated-score-track";
  import { abcScoreSourceFromSong } from "#lib/score-playback";
  import { getSongTransposition } from "#lib/song-transposition";
  import {
    hasLibraryRight,
    libraryFileUrl,
    loadApiConfig,
    loadUiConfig,
  } from "#lib/api";
  import {
    fetchSharedTrackBlob,
    loadSharedArrangement,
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
  import { LocalTrackStore } from "#lib/local-tracks";
  import * as m from "#lib/paraglide/messages.js";
  import { stopGlobalPlayback } from "#lib/playback-controller.svelte.js";
  import RehearsalDrawer, {
    type AudioInputOption,
    type SectionItem,
  } from "#lib/RehearsalDrawer.svelte";

  const library = $derived(page.params.library ?? "");
  const path = $derived(page.params.path ?? "");
  let source = $state<ChordProSong>();
  let songMetadata = $state<SongMetadata>({});

  const engine = new MultitrackEngine();
  let trackStore: LocalTrackStore | undefined;
  let lfsCache: LfsBlobCache | undefined;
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
  let arrangementLoading: Promise<void> = Promise.resolve();
  // Incremented by user edits so a slow initial load cannot overwrite them.
  let trackMutationEpoch = 0;

  function markTracksMutated() {
    trackMutationEpoch += 1;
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

  function getTrackStore(): LocalTrackStore {
    if (!trackStore) trackStore = new LocalTrackStore();
    return trackStore;
  }

  function getLfsCache(): LfsBlobCache | undefined {
    if (typeof indexedDB === "undefined") return undefined;
    if (!lfsCache) lfsCache = new LfsBlobCache();
    return lfsCache;
  }

  let draftSyncQueue: Promise<void> = Promise.resolve();

  function syncDraftToLocalStore(): Promise<void> {
    const run = draftSyncQueue.then(() => writeDraftToLocalStore());
    draftSyncQueue = run.catch(() => undefined);
    return run;
  }

  async function writeDraftToLocalStore() {
    const store = getTrackStore();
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
    if (!source) return;
    const abcSource = abcScoreSourceFromSong(source);
    if (!abcSource) {
      removeGeneratedScoreTrack(engine);
      return;
    }
    try {
      await installGeneratedScoreTrack(
        engine,
        abcSource,
        abcAudioTransposition(
          songMetadata.key,
          undefined,
          getSongTransposition(library, path),
        ),
        controller.signal,
        generatedScoreBaseConfigs,
      );
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      // The generated mixer track carries the load error state.
    } finally {
      if (generation === scoreRenderGeneration) {
        scoreRenderController = undefined;
      }
    }
  }

  async function loadLocalTracks(
    requestedLibrary: string,
    requestedPath: string,
    generation: number,
  ) {
    const mutationEpoch = trackMutationEpoch;
    const routeStale = () => generation !== loadGeneration;
    const stale = () => routeStale() || mutationEpoch !== trackMutationEpoch;
    engine.cancelRecording();
    engine.clearTracks();
    engine.setMarkers([]);
    engine.setLoop(null);
    engine.setSpatialMode("stereo");
    trackBlobs = {};
    generatedScoreBaseConfigs = [];
    loopDraftStart = null;
    rehearsalError = "";
    latencyMs = undefined;

    try {
      if (isLocalLibraryId(requestedLibrary)) {
        const backend = await repositories.get(requestedLibrary);
        if (routeStale()) return;
        canEdit = Boolean(
          backend &&
          backend.capabilities.write &&
          backend.kind !== "local-files",
        );
      } else {
        const apiConfig = await loadApiConfig().catch(() => undefined);
        if (routeStale()) return;
        canEdit = apiConfig
          ? hasLibraryRight(
              apiConfig.roles.libraries,
              requestedLibrary,
              "editor",
            )
          : false;
      }
    } catch {
      canEdit = false;
    }

    let localLoaded:
      Awaited<ReturnType<LocalTrackStore["loadSong"]>> | undefined;
    try {
      localLoaded = await getTrackStore().loadSong(
        requestedLibrary,
        requestedPath,
      );
      if (stale()) return;
      latencyMs = localLoaded.latencyMs;
      engine.setSpatialMode(localLoaded.spatialMode);
    } catch {
      // Local tracks are optional; keep DAW view usable even if IDB fails
    }
    if (stale()) return;

    sharedArrangement = null;
    sharedTrackRefs = {};
    sharedTrackIds = {};
    trackFileNames = {};
    hasUnsavedChanges = false;
    saveNotice = "";

    let shared: LoadedSharedArrangement | null = null;
    try {
      shared = await loadSharedArrangement(requestedLibrary, requestedPath);
      if (stale()) return;
      sharedArrangement = shared;
      generatedScoreBaseConfigs = shared?.generatedTracks ?? [];
      if (shared) {
        const nextRefs: typeof sharedTrackRefs = {};
        const nextIds: Record<string, boolean> = {};
        for (const item of shared.tracks) {
          nextRefs[item.config.id] = {
            repoPath: item.repoPath,
            ...(item.oid ? { oid: item.oid } : {}),
            ...(item.size !== undefined ? { size: item.size } : {}),
          };
          nextIds[item.config.id] = true;
        }
        sharedTrackRefs = nextRefs;
        sharedTrackIds = nextIds;
      }
    } catch {
      // Offline or unavailable: fall back to local drafts
    }

    const hasLocalDraft = Boolean(
      localLoaded &&
      (localLoaded.tracks.length > 0 ||
        localLoaded.generatedTracks.length > 0 ||
        localLoaded.markers.length > 0),
    );
    if (hasLocalDraft && localLoaded) {
      if (localLoaded.generatedTracks.length > 0) {
        generatedScoreBaseConfigs = localLoaded.generatedTracks;
      }
      hasUnsavedChanges = true;
      engine.setMarkers(localLoaded.markers);
      for (const item of localLoaded.tracks) {
        if (stale()) return;
        trackBlobs[item.config.id] = item.blob;
        await engine.loadTrack(item.config, item.blob);
      }
      return;
    }

    if (shared) {
      engine.setMarkers(shared.markers);
      const cache = getLfsCache();
      for (const item of shared.tracks) {
        if (stale()) return;
        try {
          const blob = await fetchSharedTrackBlob(
            requestedLibrary,
            item.repoPath,
            item.oid,
            cache,
          );
          if (stale()) return;
          trackBlobs[item.config.id] = blob;
          await engine.loadTrack(item.config, blob);
        } catch {
          rehearsalError = m.audioDecodeError();
        }
      }
    }
  }

  function handlePlayPause() {
    rehearsalError = "";
    if (mtState.playing) {
      engine.pause();
    } else {
      stopGlobalPlayback();
      void engine.play().catch(() => {
        rehearsalError = m.audioDecodeError();
      });
    }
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
    const parsedTempo = Number(songMetadata.tempo);
    const bpm =
      Number.isFinite(parsedTempo) && parsedTempo >= 40 && parsedTempo <= 240
        ? parsedTempo
        : 100;
    stopGlobalPlayback();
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
      void getTrackStore()
        .updateTrack(library, path, id, normalizedPatch)
        .catch(() => undefined);
    }
  }

  function handleDeleteTrack(id: string) {
    if (mtState.tracks.find((track) => track.id === id)?.generated) return;
    engine.removeTrack(id);
    delete trackBlobs[id];
    delete trackFileNames[id];
    markTracksMutated();
    void syncDraftToLocalStore();
  }

  async function handleSaveToLibrary() {
    if (!canEdit || saving) return;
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
        cache: getLfsCache(),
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
      await getTrackStore()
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
    if (saving) return;
    await getTrackStore()
      .clearSongDraft(library, path)
      .catch(() => undefined);
    const generation = ++loadGeneration;
    await loadLocalTracks(library, path, generation);
    if (generation === loadGeneration) void syncGeneratedScoreTrack();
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
    latencyMs = nextLatency;
    void getTrackStore()
      .saveLatencyMs(library, path, nextLatency)
      .catch(() => undefined);
  }

  function handleSetSectionMarkerNow(section: number) {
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
    engine.dispose();
    void trackStore?.close();
    void lfsCache?.close();
  });

  $effect(() => {
    if (library && path) {
      const generation = ++loadGeneration;
      const metadataLoading = loadSongMetadata(library, path, generation);
      arrangementLoading = loadLocalTracks(library, path, generation).catch(
        () => undefined,
      );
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
  state={mtState}
  {canRecord}
  error={rehearsalError}
  {audioInputs}
  {selectedDeviceId}
  {countInBeats}
  {latencyMs}
  markMode={false}
  {loopDraftStart}
  sections={songSectionItems}
  canSaveToLibrary={canEdit}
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
