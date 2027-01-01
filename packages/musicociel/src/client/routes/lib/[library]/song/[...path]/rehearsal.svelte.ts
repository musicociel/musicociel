import { page } from "$app/state";
import { sections } from "@musicociel/chordpro";
import type { ChordProSong } from "@musicociel/chordpro";
import {
  markerTimeForSection,
  newTrackId,
  normalizeTrackName,
  upsertSectionMarker,
  type MultitrackState,
  type TrackConfig,
} from "@musicociel/multitrack";
import {
  abcPlaybackPositionsAt,
  abcPlaybackTimeAtPosition,
  type AbcPlaybackPosition,
  type AbcPlaybackTimeline,
} from "../../../../../../core/abc-playback.js";
import {
  installGeneratedScoreTrack,
  removeGeneratedScoreTrack,
} from "#lib/generated-score-track";
import { abcScoreSourceFromSong } from "#lib/score-playback";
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
import {
  adoptStandalonePlayback,
  getPlaybackEngine,
  playbackState,
  setStandaloneScorePlayback,
  standalonePlaybackKey,
} from "#lib/playback-controller.svelte.js";

export interface RehearsalSong {
  readonly library: string;
  readonly path: string;
  readonly source: ChordProSong | undefined;
  readonly tempo: unknown;
  readonly audioTransposition: number;
  readonly title: string | undefined;
  readonly returnHref: string;
}

export function createRehearsal(song: RehearsalSong) {
  const engine = getPlaybackEngine();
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
  let scoreRenderGeneration = 0;
  let scoreTimeline = $state<AbcPlaybackTimeline | undefined>();
  let renderedScoreKey = "";
  let sharedGeneratedScoreConfigs = $state<TrackConfig[]>([]);
  let generatedScoreConfigResolved = $state(false);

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
  const generatedScorePositions = $derived.by<AbcPlaybackPosition[]>(() => {
    if (!rehearsalOpen || !scoreTimeline) return [];
    const track = mtState.tracks.find((item) => item.generated === "abc-score");
    if (!track?.loaded) return [];
    const scoreTime = mtState.currentTime - track.offset;
    if (scoreTime < 0) return [];
    return abcPlaybackPositionsAt(scoreTimeline, scoreTime);
  });

  $effect(() => {
    const open = rehearsalOpen;
    const source = song.source;
    const audioTransposition = song.audioTransposition;
    const configResolved = generatedScoreConfigResolved;
    if (!open || !source || !configResolved) return;
    const abcSource = abcScoreSourceFromSong(source);
    if (!abcSource) {
      renderedScoreKey = "";
      scoreTimeline = undefined;
      removeGeneratedScoreTrack(engine);
      return;
    }
    const key = `${audioTransposition}\n${abcSource}`;
    if (key === renderedScoreKey && scoreTimeline) return;
    const ownerKey = standalonePlaybackKey(song.library, song.path);
    if (
      playbackState.item?.key === ownerKey &&
      playbackState.scoreKey === key &&
      playbackState.scoreTimeline
    ) {
      renderedScoreKey = key;
      scoreTimeline = playbackState.scoreTimeline;
      return;
    }

    const generation = ++scoreRenderGeneration;
    const controller = new AbortController();
    void installGeneratedScoreTrack(
      engine,
      abcSource,
      audioTransposition,
      controller.signal,
      sharedGeneratedScoreConfigs,
    )
      .then((timeline) => {
        if (generation !== scoreRenderGeneration) return;
        renderedScoreKey = key;
        scoreTimeline = timeline;
        setStandaloneScorePlayback(ownerKey, key, timeline);
      })
      .catch((cause) => {
        if (generation !== scoreRenderGeneration) return;
        if (cause instanceof Error && cause.name === "AbortError") return;
        renderedScoreKey = "";
        scoreTimeline = undefined;
      });
    return () => {
      controller.abort();
      if (scoreRenderGeneration === generation) scoreRenderGeneration += 1;
    };
  });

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
    force = false,
  ) {
    const ownerKey = standalonePlaybackKey(requestedLibrary, requestedPath);
    const wasCurrent = playbackState.item?.key === ownerKey;
    if (
      !adoptStandalonePlayback(
        {
          key: ownerKey,
          title: song.title ?? requestedPath.split("/").at(-1) ?? requestedPath,
          returnHref: song.returnHref,
        },
        { force },
      )
    ) {
      return;
    }
    const generation = ++tracksLoadGeneration;
    const ownsPlayback = () => playbackState.item?.key === ownerKey;
    if (wasCurrent && !force && engine.getState().tracks.length > 0) {
      sharedGeneratedScoreConfigs = engine
        .getState()
        .tracks.filter((track) => track.generated === "abc-score")
        .map((track) => ({ ...track }));
      generatedScoreConfigResolved = true;
      if (engine.getState().tracks.length > 0) rehearsalOpen = true;
      return;
    }
    engine.cancelRecording();
    engine.clearTracks();
    scoreRenderGeneration += 1;
    renderedScoreKey = "";
    scoreTimeline = undefined;
    sharedGeneratedScoreConfigs = [];
    generatedScoreConfigResolved = false;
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
      if (generation !== tracksLoadGeneration || !ownsPlayback()) return;
      latencyMs = loadedLocal.latencyMs;
      engine.setSpatialMode(loadedLocal.spatialMode);
    } catch {
      // Local tracks are optional; keep song view working even if IDB fails
    }

    if (
      loadedLocal &&
      (loadedLocal.tracks.length > 0 ||
        loadedLocal.generatedTracks.length > 0 ||
        loadedLocal.markers.length > 0)
    ) {
      sharedGeneratedScoreConfigs = loadedLocal.generatedTracks;
      generatedScoreConfigResolved = true;
      engine.setMarkers(loadedLocal.markers);
      if (loadedLocal.tracks.length > 0) rehearsalOpen = true;
      for (const item of loadedLocal.tracks) {
        if (generation !== tracksLoadGeneration || !ownsPlayback()) return;
        await engine.loadTrack(item.config, item.blob);
      }
      return;
    }

    try {
      const shared = await loadSharedArrangement(
        requestedLibrary,
        requestedPath,
      );
      if (generation !== tracksLoadGeneration || !ownsPlayback()) return;
      generatedScoreConfigResolved = true;
      if (!shared) return;
      sharedGeneratedScoreConfigs = shared.generatedTracks;
      engine.setMarkers(shared.markers);
      if (shared.tracks.length > 0) rehearsalOpen = true;
      const cache = getLfsCache();
      for (const item of shared.tracks) {
        if (generation !== tracksLoadGeneration || !ownsPlayback()) return;
        try {
          const blob = await fetchSharedTrackBlob(
            requestedLibrary,
            item.repoPath,
            item.oid,
            cache,
          );
          if (generation !== tracksLoadGeneration || !ownsPlayback()) return;
          await engine.loadTrack(item.config, blob);
        } catch {
          // Skip audio tracks that cannot be fetched offline
        }
      }
    } catch {
      if (generation === tracksLoadGeneration) {
        generatedScoreConfigResolved = true;
      }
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

  function handleScorePositionSelect(position: AbcPlaybackPosition) {
    if (!scoreTimeline) return;
    const time = abcPlaybackTimeAtPosition(scoreTimeline, position);
    if (time === undefined) return;
    const track = mtState.tracks.find((item) => item.generated === "abc-score");
    engine.seek(time + (track?.offset ?? 0));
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
      void loadLocalTracks(song.library, song.path, true);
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
    if (mtState.recording || mtState.countingIn) engine.cancelRecording();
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
    get scorePositions() {
      return generatedScorePositions;
    },
    selectScorePosition: handleScorePositionSelect,
    stopFollowing: () => (followPlayback = false),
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
