import { page } from "$app/state";
import { sections } from "@musicociel/chordpro";
import type { ChordProSong } from "@musicociel/chordpro";
import {
  markerTimeForSection,
  MultitrackEngine,
  newTrackId,
  normalizeTrackName,
  upsertSectionMarker,
  type MultitrackState,
  type TrackConfig,
} from "@musicociel/multitrack";
import { appLinkParams } from "#lib/api";
import * as m from "#lib/paraglide/messages.js";
import type { SectionItem } from "#lib/RehearsalDrawer.svelte";
import { LfsBlobCache } from "@musicociel/git-lfs/client";
import { LocalTrackStore } from "#lib/local-tracks";
import {
  fetchSharedTrackBlob,
  loadSharedArrangement,
} from "#lib/shared-tracks";
import { sectionLabel } from "#lib/section-label";

export interface RehearsalSong {
  readonly library: string;
  readonly path: string;
  readonly source: ChordProSong | undefined;
  readonly tempo: unknown;
}

export function createRehearsal(song: RehearsalSong) {
  const engine = new MultitrackEngine();
  let trackStore: LocalTrackStore | undefined;
  let lfsCache: LfsBlobCache | undefined;
  let mtState = $state<MultitrackState>(engine.getState());
  let rehearsalOpen = $state(false);
  let followPlayback = $state(true);
  let markMode = $state(false);
  let loopDraftStart = $state<number | null>(null);
  let latencyMs = $state<number | undefined>(undefined);
  let canRecord = $state(false);
  let tracksLoadGeneration = 0;

  const songSectionItems = $derived.by<SectionItem[]>(() => {
    if (!song.source) return [];
    const list = sections(song.source);
    return list.map((section, position) => ({
      index: section.index,
      label: sectionLabel(section, list) || `${m.section()} ${position + 1}`,
    }));
  });
  const nextUnmarkedSection = $derived.by<SectionItem | undefined>(() => {
    const marked = mtState.markers.map((item) => item.position.section);
    return songSectionItems.find((item) => !marked.includes(item.index));
  });
  const rehearsalActiveSection = $derived(
    rehearsalOpen && followPlayback && mtState.markers.length > 0
      ? mtState.activeSection
      : undefined,
  );
  const canSelectSectionForRehearsal = $derived(
    rehearsalOpen && (markMode || mtState.markers.length > 0),
  );
  function getTrackStore(): LocalTrackStore {
    trackStore ??= new LocalTrackStore();
    return trackStore;
  }

  function getLfsCache(): LfsBlobCache | undefined {
    if (typeof indexedDB === "undefined") return undefined;
    lfsCache ??= new LfsBlobCache();
    return lfsCache;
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
    loopDraftStart = null;
    markMode = appLinkParams(page.url.hash).get("mark") === "1";
    if (markMode) rehearsalOpen = true;
    latencyMs = undefined;

    let loadedLocal:
      Awaited<ReturnType<LocalTrackStore["loadSong"]>> | undefined;
    try {
      loadedLocal = await getTrackStore().loadSong(
        requestedLibrary,
        requestedPath,
      );
      if (generation !== tracksLoadGeneration) return;
      latencyMs = loadedLocal.latencyMs;
      engine.setSpatialMode(loadedLocal.spatialMode);
    } catch {
      // Local tracks are optional; keep song view working even if IDB fails
    }

    if (
      loadedLocal &&
      (loadedLocal.tracks.length > 0 || loadedLocal.markers.length > 0)
    ) {
      engine.setMarkers(loadedLocal.markers);
      if (loadedLocal.tracks.length > 0) rehearsalOpen = true;
      for (const item of loadedLocal.tracks) {
        if (generation !== tracksLoadGeneration) return;
        await engine.loadTrack(item.config, item.blob);
      }
      return;
    }

    try {
      const shared = await loadSharedArrangement(
        requestedLibrary,
        requestedPath,
      );
      if (generation !== tracksLoadGeneration || !shared) return;
      engine.setMarkers(shared.markers);
      if (shared.tracks.length > 0) rehearsalOpen = true;
      const cache = getLfsCache();
      for (const item of shared.tracks) {
        if (generation !== tracksLoadGeneration) return;
        try {
          const blob = await fetchSharedTrackBlob(
            requestedLibrary,
            item.repoPath,
            item.oid,
            cache,
          );
          if (generation !== tracksLoadGeneration) return;
          await engine.loadTrack(item.config, blob);
        } catch {
          // Skip audio tracks that cannot be fetched offline
        }
      }
    } catch {
      // Shared tracks are optional; keep song view working offline
    }
  }

  function handlePlayPause() {
    if (mtState.playing) engine.pause();
    else void engine.play();
  }

  function handleSeek(time: number) {
    engine.seek(time);
  }

  async function handleRecordStart() {
    if (!canRecord) return;
    rehearsalOpen = true;
    const parsedTempo = Number(song.tempo);
    const bpm =
      Number.isFinite(parsedTempo) && parsedTempo >= 40 && parsedTempo <= 240
        ? parsedTempo
        : 100;
    try {
      await engine.startRecording({
        countInBeats: 0,
        bpm,
        ...(latencyMs !== undefined ? { latencyMs } : {}),
      });
    } catch {
      // Ignore mic rejection
    }
  }

  async function handleRecordStop() {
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
    const loaded = await engine.loadTrack(config, take.blob);
    if (loaded.error) {
      engine.removeTrack(config.id);
      return;
    }
    await getTrackStore()
      .addTrack(song.library, song.path, config, take.blob)
      .catch(() => undefined);
  }

  function handleRecordCancel() {
    engine.cancelRecording();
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
      .saveMarkers(song.library, song.path, next)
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

  function mount() {
    canRecord =
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined";
    return engine.subscribe((value) => {
      mtState = value;
    });
  }

  function destroy() {
    engine.dispose();
    void trackStore?.close().catch(() => undefined);
    void lfsCache?.close().catch(() => undefined);
  }

  return {
    get state() {
      return mtState;
    },
    get open() {
      return rehearsalOpen;
    },
    get followPlayback() {
      return followPlayback;
    },
    get markMode() {
      return markMode;
    },
    get loopDraftStart() {
      return loopDraftStart;
    },
    get canRecord() {
      return canRecord;
    },
    get nextUnmarkedSection() {
      return nextUnmarkedSection;
    },
    get activeSection() {
      return rehearsalActiveSection;
    },
    get canSelectSection() {
      return canSelectSectionForRehearsal;
    },
    toggleFollow: () => (followPlayback = !followPlayback),
    toggleMarkMode: () => (markMode = !markMode),
    toggle: toggleRehearsal,
    load: loadLocalTracks,
    playPause: handlePlayPause,
    seek: handleSeek,
    recordStart: handleRecordStart,
    recordStop: handleRecordStop,
    recordCancel: handleRecordCancel,
    loopClick: handleLoopClick,
    selectSection: handleSectionSelect,
    markNextSection: handleMarkNextSection,
    mount,
    destroy,
  };
}
