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
import { removeGeneratedScoreTrack } from "#lib/generated-score-track";
import { abcScoreSourceFromSong } from "#lib/score-playback";
import { appLinkParams } from "#lib/api";
import * as m from "#lib/paraglide/messages.js";
import type { SectionItem } from "#lib/RehearsalDrawer.svelte";
import { sectionLabel } from "#lib/section-label";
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
  getSongArrangementTrackStore,
  installSongArrangementGeneratedScore,
} from "#lib/song-arrangement";
import {
  currentSongArrangementPlaybackData,
  prepareSongArrangementPlayback,
} from "#lib/song-playback";

export interface RehearsalSong {
  readonly library: string;
  readonly path: string;
  readonly source: ChordProSong | undefined;
  readonly waitForSource: () => Promise<ChordProSong | undefined>;
  readonly tempo: unknown;
  readonly audioTransposition: number;
  readonly title: string | undefined;
  readonly returnHref: string;
}

export function createRehearsal(song: RehearsalSong) {
  const engine = getPlaybackEngine();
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

  const ownerKey = $derived(standalonePlaybackKey(song.library, song.path));
  const attachedPlayback = $derived(
    playbackItemMatchesSong(playbackState.item, song.library, song.path),
  );
  const playlistQueue = $derived(
    attachedPlayback &&
      playbackState.item?.kind === "playlist-entry" &&
      playbackState.playlistActive,
  );
  const arrangementLoadIncomplete = $derived(
    playbackState.item?.key === ownerKey &&
      !playbackState.itemLoading &&
      currentSongArrangementPlaybackData(song.library, song.path) === undefined,
  );
  const canStartPlayback = $derived(
    !playbackItemMatchesSong(playbackState.item, song.library, song.path) ||
      arrangementLoadIncomplete,
  );
  const displayedState = $derived.by<MultitrackState>(() => {
    if (playbackState.item?.key === ownerKey || attachedPlayback) {
      return mtState;
    }
    return inactivePlaybackViewState(mtState);
  });
  const effectiveScoreTimeline = $derived(
    playbackState.item?.key === ownerKey
      ? scoreTimeline
      : attachedPlayback
        ? playbackState.scoreTimeline
        : undefined,
  );

  const songSectionItems = $derived.by<SectionItem[]>(() => {
    if (!song.source) return [];
    const list = sections(song.source);
    return list.map((section, position) => ({
      index: section.index,
      label: sectionLabel(section, list) || `${m.section()} ${position + 1}`,
    }));
  });
  const nextUnmarkedSection = $derived.by<SectionItem | undefined>(() => {
    const marked = displayedState.markers.map((item) => item.position.section);
    return songSectionItems.find((item) => !marked.includes(item.index));
  });
  const rehearsalActiveSection = $derived(
    rehearsalOpen && followPlayback && displayedState.markers.length > 0
      ? displayedState.activeSection
      : undefined,
  );
  const canSelectSectionForRehearsal = $derived(
    rehearsalOpen && (markMode || displayedState.markers.length > 0),
  );
  const generatedScorePositions = $derived.by<AbcPlaybackPosition[]>(() => {
    if (!rehearsalOpen || !effectiveScoreTimeline) return [];
    const track = displayedState.tracks.find(
      (item) => item.generated === "abc-score",
    );
    if (!track?.loaded) return [];
    const scoreTime = displayedState.currentTime - track.offset;
    if (scoreTime < 0) return [];
    return abcPlaybackPositionsAt(effectiveScoreTimeline, scoreTime);
  });

  function playbackTitle(path: string): string {
    return song.title ?? path.split("/").at(-1) ?? path;
  }

  function controlsArrangement(): boolean {
    return (
      playbackState.item?.key === ownerKey &&
      currentSongArrangementPlaybackData(song.library, song.path) !== undefined
    );
  }

  function applyArrangementData(library: string, path: string): void {
    const data = currentSongArrangementPlaybackData(library, path);
    if (!data) {
      generatedScoreConfigResolved = false;
      return;
    }
    sharedGeneratedScoreConfigs = data.generatedScoreBaseConfigs;
    latencyMs = data.latencyMs;
    generatedScoreConfigResolved = true;
    if (engine.getState().tracks.length > 0) rehearsalOpen = true;
  }

  async function preparePlayback(options: {
    force?: boolean;
    autoplay?: boolean;
    reload?: boolean;
  }) {
    const targetLibrary = song.library;
    const targetPath = song.path;
    const result = await prepareSongArrangementPlayback({
      library: targetLibrary,
      path: targetPath,
      title: playbackTitle(targetPath),
      returnHref: song.returnHref,
      getScore: async () => {
        const loadedSource = (await song.waitForSource()) ?? song.source;
        return {
          source:
            rehearsalOpen &&
            song.library === targetLibrary &&
            song.path === targetPath
              ? loadedSource
              : undefined,
          audioTransposition: song.audioTransposition,
        };
      },
      ...(options.force !== undefined ? { force: options.force } : {}),
      ...(options.autoplay !== undefined ? { autoplay: options.autoplay } : {}),
      ...(options.reload !== undefined ? { reload: options.reload } : {}),
    });
    if (result === "started" || result === "attached") {
      applyArrangementData(song.library, song.path);
    }
    return result;
  }

  $effect(() => {
    const open = rehearsalOpen;
    const source = song.source;
    const audioTransposition = song.audioTransposition;
    const configResolved = generatedScoreConfigResolved;
    const keyOwner = ownerKey;
    if (!open || !source || !configResolved) return;
    if (playbackState.item?.key !== keyOwner) return;
    const abcSource = abcScoreSourceFromSong(source);
    if (!abcSource) {
      renderedScoreKey = "";
      scoreTimeline = undefined;
      removeGeneratedScoreTrack(engine);
      setStandaloneScorePlayback(keyOwner, "", undefined);
      return;
    }
    const key = `${audioTransposition}\n${abcSource}`;
    if (key === renderedScoreKey && scoreTimeline) return;
    if (
      playbackState.item?.key === keyOwner &&
      playbackState.scoreKey === key &&
      playbackState.scoreTimeline
    ) {
      renderedScoreKey = key;
      scoreTimeline = playbackState.scoreTimeline;
      return;
    }

    const generation = ++scoreRenderGeneration;
    const controller = new AbortController();
    void installSongArrangementGeneratedScore({
      engine,
      source,
      audioTransposition,
      signal: controller.signal,
      baseConfigs: sharedGeneratedScoreConfigs,
    })
      .then((rendered) => {
        if (generation !== scoreRenderGeneration) return;
        renderedScoreKey = rendered.timeline ? key : "";
        scoreTimeline = rendered.timeline;
        setStandaloneScorePlayback(
          keyOwner,
          rendered.timeline ? key : "",
          rendered.timeline,
        );
      })
      .catch((cause) => {
        if (generation !== scoreRenderGeneration) return;
        if (cause instanceof Error && cause.name === "AbortError") return;
        renderedScoreKey = "";
        scoreTimeline = undefined;
        setStandaloneScorePlayback(keyOwner, "", undefined);
      });
    return () => {
      controller.abort();
      if (scoreRenderGeneration === generation) scoreRenderGeneration += 1;
    };
  });

  $effect(() => {
    const title = song.title;
    if (!title || playbackState.item?.key !== ownerKey) return;
    if (playbackState.item.title !== title) {
      void preparePlayback({});
    }
  });

  async function loadLocalTracks(
    requestedLibrary: string,
    requestedPath: string,
    force = false,
  ) {
    const generation = ++tracksLoadGeneration;
    markMode = appLinkParams(page.url.hash).get("mark") === "1";
    if (markMode) rehearsalOpen = true;
    const result = await prepareSongArrangementPlayback({
      library: requestedLibrary,
      path: requestedPath,
      title: song.title ?? requestedPath.split("/").at(-1) ?? requestedPath,
      returnHref: song.returnHref,
      getScore: async () => {
        const loadedSource = (await song.waitForSource()) ?? song.source;
        return {
          source:
            rehearsalOpen &&
            song.library === requestedLibrary &&
            song.path === requestedPath
              ? loadedSource
              : undefined,
          audioTransposition: song.audioTransposition,
        };
      },
      ...(force ? { force } : {}),
    });
    if (generation !== tracksLoadGeneration) return;
    if (result === "started" || result === "attached") {
      applyArrangementData(requestedLibrary, requestedPath);
    } else if (result === "active-in-queue") {
      generatedScoreConfigResolved = false;
      if (playbackState.mt.tracks.length > 0) rehearsalOpen = true;
    } else {
      generatedScoreConfigResolved = false;
    }
  }

  function handlePlayPause() {
    if (
      playbackItemMatchesSong(playbackState.item, song.library, song.path) &&
      !arrangementLoadIncomplete
    ) {
      playbackPlayPause();
      return;
    }
    void preparePlayback({
      force: true,
      autoplay: true,
      reload: arrangementLoadIncomplete,
    });
  }

  function handleSeek(time: number) {
    if (!playbackItemMatchesSong(playbackState.item, song.library, song.path)) {
      return;
    }
    engine.seek(time);
  }

  async function handleRecordStart() {
    if (!canRecord) return;
    rehearsalOpen = true;
    if (!controlsArrangement()) {
      const result = await preparePlayback({
        force: true,
        autoplay: false,
        reload: arrangementLoadIncomplete,
      });
      if (result !== "started" && result !== "attached") return;
    }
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
    if (!take || !controlsArrangement()) return;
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
    const data = currentSongArrangementPlaybackData(song.library, song.path);
    if (data) data.trackBlobs[config.id] = take.blob;
    await getSongArrangementTrackStore()
      .addTrack(song.library, song.path, config, take.blob)
      .catch(() => undefined);
  }

  function handleRecordCancel() {
    engine.cancelRecording();
  }

  function handleLoopClick() {
    if (!playbackItemMatchesSong(playbackState.item, song.library, song.path)) {
      return;
    }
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
    if (!controlsArrangement()) return;
    const next = upsertSectionMarker(
      mtState.markers,
      sectionIndex,
      mtState.currentTime,
    );
    engine.setMarkers(next);
    void getSongArrangementTrackStore()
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
    if (!effectiveScoreTimeline) return;
    const time = abcPlaybackTimeAtPosition(effectiveScoreTimeline, position);
    if (time === undefined) return;
    const track = displayedState.tracks.find(
      (item) => item.generated === "abc-score",
    );
    engine.seek(time + (track?.offset ?? 0));
  }

  function handleMarkNextSection() {
    if (!nextUnmarkedSection) return;
    handleSetSectionMarkerNow(nextUnmarkedSection.index);
  }

  function nextSong() {
    void playbackNextSong();
  }

  function previousSong() {
    void playbackPreviousSong();
  }

  function toggleRehearsal() {
    if (rehearsalOpen) {
      engine.cancelRecording();
      if (
        playbackItemMatchesSong(playbackState.item, song.library, song.path)
      ) {
        engine.pause();
      }
      markMode = false;
      rehearsalOpen = false;
    } else {
      rehearsalOpen = true;
      void loadLocalTracks(song.library, song.path);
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
  }

  return {
    get state() {
      return displayedState;
    },
    get open() {
      return rehearsalOpen;
    },
    get playlistQueue() {
      return playlistQueue;
    },
    get playlistLoop() {
      return playbackState.playlistLoop;
    },
    get canStartPlayback() {
      return canStartPlayback;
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
    nextSong,
    previousSong,
    togglePlaylistLoop,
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
