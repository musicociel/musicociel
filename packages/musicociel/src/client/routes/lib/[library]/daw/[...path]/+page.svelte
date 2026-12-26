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
  import { parseSong } from "../../../../../../core/index.js";
  import { libraryFileUrl, loadUiConfig } from "#lib/api";
  import {
    cacheOnlineSongContent,
    resolveSongContent,
  } from "#lib/song-loading";
  import { sectionLabel } from "#lib/section-label";
  import { IndexedDbPublicationStore } from "#lib/storage";
  import { LocalTrackStore } from "#lib/local-tracks";
  import * as m from "#lib/paraglide/messages.js";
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
  let trackBlobs: Record<string, Blob> = {};
  let mtState = $state<MultitrackState>(engine.getState());
  let loopDraftStart = $state<number | null>(null);
  let rehearsalError = $state("");
  let audioInputs = $state<AudioInputOption[]>([]);
  let selectedDeviceId = $state("");
  let countInBeats = $state(0);
  let latencyMs = $state<number | undefined>(undefined);
  let canRecord = $state(false);
  let loadGeneration = 0;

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
      await loadUiConfig();
      const store = new IndexedDbPublicationStore(requestedLibrary);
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

  async function loadLocalTracks(
    requestedLibrary: string,
    requestedPath: string,
    generation: number,
  ) {
    engine.cancelRecording();
    engine.clearTracks();
    engine.setMarkers([]);
    engine.setLoop(null);
    engine.setSpatialMode("stereo");
    trackBlobs = {};
    loopDraftStart = null;
    rehearsalError = "";
    latencyMs = undefined;

    try {
      const loaded = await getTrackStore().loadSong(
        requestedLibrary,
        requestedPath,
      );
      if (generation !== loadGeneration) return;
      latencyMs = loaded.latencyMs;
      engine.setSpatialMode(loaded.spatialMode);
      engine.setMarkers(loaded.markers);
      for (const item of loaded.tracks) {
        if (generation !== loadGeneration) return;
        trackBlobs[item.config.id] = item.blob;
        await engine.loadTrack(item.config, item.blob);
      }
    } catch {
      // Local tracks are optional; keep DAW view usable even if IDB fails
    }
  }

  function handlePlayPause() {
    rehearsalError = "";
    if (mtState.playing) {
      engine.pause();
    } else {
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
    await getTrackStore()
      .addTrack(library, path, config, take.blob)
      .catch(() => undefined);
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
    void getTrackStore()
      .saveMarkers(library, path, updated)
      .catch(() => undefined);
  }

  function handleClearSectionMarker(section: number) {
    const updated = removeSectionMarker(mtState.markers, section);
    engine.setMarkers(updated);
    void getTrackStore()
      .saveMarkers(library, path, updated)
      .catch(() => undefined);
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
  });

  $effect(() => {
    if (library && path) {
      const generation = ++loadGeneration;
      void loadSongMetadata(library, path, generation);
      void loadLocalTracks(library, path, generation);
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
  getWaveformEnvelope={(id, trimStartSec, durationSec, columnCount) =>
    engine.getTrackWaveformEnvelope(id, trimStartSec, durationSec, columnCount)}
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
  onToggleMarkMode={() =>
    void goto(
      resolve("/lib/[library]/song/[...path]#mark=1", { library, path }),
    )}
  onSetSectionMarkerNow={handleSetSectionMarkerNow}
  onClearSectionMarker={handleClearSectionMarker}
  onJumpToMarker={(time) => {
    engine.seek(time);
  }}
/>
