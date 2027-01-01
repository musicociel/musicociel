import type { ChordProSong } from "@musicociel/chordpro";
import { MultitrackEngine, type MultitrackState } from "@musicociel/multitrack";
import type { AbcPlaybackTimeline } from "../../core/abc-playback.js";
import {
  generatedScoreTrackConfig,
  generatedScoreTrackId,
  installPreparedGeneratedScoreTracks,
  prewarmPreparedScoreTracks,
} from "./generated-score-track.js";
import {
  applyPlaylistVoiceSettings,
  defaultPlaylistVoiceSettings,
  loadPlaylistVoiceSettings,
  savePlaylistVoiceSettings,
  type PlaylistVoiceMode,
  type PlaylistVoiceRowSettings,
  type PlaylistVoiceSettings,
} from "./playlist-voice-settings.js";
import {
  abcScoreSourceFromSong,
  prepareScorePlayback,
  type PreparedScorePlayback,
  type ScorePlaybackVoice,
} from "./score-playback.js";

export interface PlaybackSongReference {
  library: string;
  path: string;
}

export interface PlaybackItem {
  key: string;
  kind: "song" | "playlist-entry";
  title: string;
  returnHref: string;
  songRef?: PlaybackSongReference;
  playlistId?: string;
  playlistTitle?: string;
  entryId?: string;
  queueIndex?: number;
  queueCount?: number;
}

export interface PlaylistPlaybackEntry {
  entryId: string;
  title: string;
  returnHref: string;
  songRef?: PlaybackSongReference;
  loadSong: () => Promise<{
    song: ChordProSong;
    audioTransposition: number;
    title?: string;
  }>;
}

export interface StartPlaylistPlaybackOptions {
  playlistId: string;
  playlistTitle: string;
  entries: readonly PlaylistPlaybackEntry[];
  startIndex: number;
}

export interface PlaybackEntryLoadContext {
  engine: MultitrackEngine;
  signal: AbortSignal;
}

export interface PlaybackEntryLoadResult {
  title?: string;
  scoreKey?: string;
  scoreTimeline?: AbcPlaybackTimeline;
  voices?: readonly ScorePlaybackVoice[];
  data?: unknown;
}

export type PlaybackEntryLoader = (
  context: PlaybackEntryLoadContext,
) => Promise<PlaybackEntryLoadResult>;

export type SongPlaybackStartResult =
  "started" | "attached" | "active-in-queue" | "blocked" | "failed";

export interface StartSongPlaybackOptions {
  library: string;
  path: string;
  title: string;
  returnHref: string;
  autoplay?: boolean;
  force?: boolean;
  reload?: boolean;
  load: PlaybackEntryLoader;
}

interface PlaybackQueueEntry {
  key: string;
  kind: PlaybackItem["kind"];
  title: string;
  returnHref: string;
  songRef?: PlaybackSongReference;
  entryId?: string;
  load: PlaybackEntryLoader;
}

interface ActiveQueue {
  id: string;
  title: string;
  kind: "song" | "playlist";
  entries: PlaybackQueueEntry[];
  sourceEntries?: readonly PlaylistPlaybackEntry[];
}

interface PreparedPlaylistEntry {
  key: string;
  abcSource: string;
  audioTransposition: number;
  title?: string;
  prepared: PreparedScorePlayback;
}

const engine = new MultitrackEngine();

export const playbackState = $state({
  mt: engine.getState() as MultitrackState,
  item: undefined as PlaybackItem | undefined,
  entryData: undefined as unknown,
  itemLoading: false,
  scoreTimeline: undefined as AbcPlaybackTimeline | undefined,
  scoreKey: "",
  currentVoices: [] as ScorePlaybackVoice[],
  playlistVoices: [] as string[],
  playlistActive: false,
  playlistLoop: false,
  queueEnded: false,
  skippedSongs: 0,
  voiceSettings: defaultPlaylistVoiceSettings() as PlaylistVoiceSettings,
});

let activeQueue: ActiveQueue | undefined;
let queueGeneration = 0;
let queueLoadController: AbortController | undefined;
let voiceScanGeneration = 0;
let queueTransitioning = false;
let activeItemLoadKey = "";
let activeItemLoadPromise: Promise<boolean> | undefined;
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal cache is not rendered reactive state
const preparedPlaylistEntries = new Map<number, PreparedPlaylistEntry>();
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal in-flight load deduplication only
const preparingPlaylistEntries = new Map<
  number,
  Promise<PreparedPlaylistEntry>
>();
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- only its size is mirrored into reactive state
const skippedPlaylistEntries = new Set<string>();

export function getPlaybackEngine(): MultitrackEngine {
  return engine;
}

export function inactivePlaybackViewState(
  state: MultitrackState,
): MultitrackState {
  return {
    ...state,
    playing: false,
    currentTime: 0,
    duration: 0,
    loop: null,
    activeSection: undefined,
    inputLevel: 0,
    tracks: [],
    markers: [],
  };
}

export function playbackItemMatchesSong(
  item: PlaybackItem | undefined,
  library: string,
  path: string,
): boolean {
  return item?.songRef?.library === library && item.songRef.path === path;
}

function setScorePlayback(
  ownerKey: string,
  key: string,
  timeline: AbcPlaybackTimeline | undefined,
  voices: readonly ScorePlaybackVoice[] = [],
): void {
  if (playbackState.item?.key !== ownerKey) return;
  playbackState.scoreKey = key;
  playbackState.scoreTimeline = timeline;
  playbackState.currentVoices = [...voices];
}

export function setStandaloneScorePlayback(
  ownerKey: string,
  key: string,
  timeline: AbcPlaybackTimeline | undefined,
  voices: readonly ScorePlaybackVoice[] = [],
): void {
  setScorePlayback(ownerKey, key, timeline, voices);
}

function clearQueueState(): void {
  activeQueue = undefined;
  queueLoadController?.abort();
  queueLoadController = undefined;
  activeItemLoadKey = "";
  activeItemLoadPromise = undefined;
  queueGeneration += 1;
  voiceScanGeneration += 1;
  queueTransitioning = false;
  preparedPlaylistEntries.clear();
  preparingPlaylistEntries.clear();
  skippedPlaylistEntries.clear();
  playbackState.item = undefined;
  playbackState.entryData = undefined;
  playbackState.itemLoading = false;
  playbackState.scoreTimeline = undefined;
  playbackState.scoreKey = "";
  playbackState.playlistActive = false;
  playbackState.queueEnded = false;
  playbackState.playlistVoices = [];
  playbackState.currentVoices = [];
  playbackState.skippedSongs = 0;
}

export function standalonePlaybackKey(library: string, path: string): string {
  return `song\0${library}\0${path}`;
}

function updateCurrentItemMetadata(
  key: string,
  patch: Pick<PlaybackItem, "title" | "returnHref">,
): void {
  if (playbackState.item?.key !== key) return;
  if (
    playbackState.item.title === patch.title &&
    playbackState.item.returnHref === patch.returnHref
  ) {
    return;
  }
  playbackState.item = { ...playbackState.item, ...patch };
}

function addPlaylistVoices(voices: readonly ScorePlaybackVoice[]): void {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- temporary local lookup only
  const known = new Set(playbackState.playlistVoices);
  const next = [...playbackState.playlistVoices];
  for (const voice of voices) {
    if (known.has(voice.name)) continue;
    known.add(voice.name);
    next.push(voice.name);
  }
  playbackState.playlistVoices = next;
}

async function preparePlaylistEntry(
  playlist: ActiveQueue,
  index: number,
): Promise<PreparedPlaylistEntry> {
  const cached = preparedPlaylistEntries.get(index);
  if (cached) return cached;
  const inFlight = preparingPlaylistEntries.get(index);
  if (inFlight) return inFlight;
  const promise = (async () => {
    const entry = playlist.sourceEntries?.[index];
    if (!entry) throw new Error("Playlist entry is unavailable");
    const loaded = await entry.loadSong();
    const abcSource = abcScoreSourceFromSong(loaded.song);
    if (!abcSource.trim()) throw new Error("Playlist entry has no ABC score");
    const prepared = await prepareScorePlayback(
      abcSource,
      loaded.audioTransposition,
    );
    if (playlist !== activeQueue) {
      throw new Error("Playlist preparation is stale");
    }
    const result = {
      key: `${loaded.audioTransposition}\n${abcSource}`,
      abcSource,
      audioTransposition: loaded.audioTransposition,
      title: loaded.title,
      prepared,
    } satisfies PreparedPlaylistEntry;
    preparedPlaylistEntries.set(index, result);
    if (preparedPlaylistEntries.size > 8) {
      for (const key of preparedPlaylistEntries.keys()) {
        if (Math.abs(key - index) > 2) preparedPlaylistEntries.delete(key);
        if (preparedPlaylistEntries.size <= 8) break;
      }
    }
    return result;
  })();
  preparingPlaylistEntries.set(index, promise);
  try {
    return await promise;
  } finally {
    if (preparingPlaylistEntries.get(index) === promise) {
      preparingPlaylistEntries.delete(index);
    }
  }
}

async function prewarmPlaylistEntry(
  playlist: ActiveQueue,
  index: number,
  generation: number,
): Promise<void> {
  if (!playlist.entries[index]) return;
  try {
    const prepared = await preparePlaylistEntry(playlist, index);
    if (generation !== queueGeneration) return;
    await prewarmPreparedScoreTracks(prepared.prepared);
  } catch {
    // Entries that cannot be rendered are skipped when reached.
  }
}

async function scanPlaylistVoices(
  playlist: ActiveQueue,
  generation: number,
): Promise<void> {
  for (let index = 0; index < playlist.entries.length; index += 1) {
    if (generation !== voiceScanGeneration) return;
    try {
      const prepared = await preparePlaylistEntry(playlist, index);
      if (generation !== voiceScanGeneration) return;
      addPlaylistVoices(prepared.prepared.voices);
    } catch {
      // Songs without ABC simply contribute no generated voices.
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function loadPlaylistEntryIntoEngine(
  playlist: ActiveQueue,
  index: number,
  context: PlaybackEntryLoadContext,
): Promise<PlaybackEntryLoadResult> {
  const preparedEntry = await preparePlaylistEntry(playlist, index);
  const timeline = await installPreparedGeneratedScoreTracks(
    context.engine,
    preparedEntry.prepared,
    context.signal,
    [],
    (voice, config, voices) =>
      applyPlaylistVoiceSettings(
        voice,
        config,
        voices,
        playbackState.voiceSettings,
      ),
  );
  return {
    ...(preparedEntry.title ? { title: preparedEntry.title } : {}),
    scoreKey: preparedEntry.key,
    scoreTimeline: timeline,
    voices: preparedEntry.prepared.voices,
  };
}

async function loadQueueIndexInternal(
  queue: ActiveQueue,
  index: number,
  autoplay: boolean,
  generation: number,
  controller: AbortController,
): Promise<boolean> {
  const entry = queue.entries[index];
  if (!entry) return false;
  queueTransitioning = true;
  playbackState.itemLoading = true;
  playbackState.queueEnded = false;
  engine.pause();
  engine.cancelRecording();
  engine.clearTracks();
  engine.setMarkers([]);
  engine.setLoop(null);
  engine.setSpatialMode("stereo");
  playbackState.item = {
    key: entry.key,
    kind: entry.kind,
    title: entry.title,
    returnHref: entry.returnHref,
    ...(entry.songRef ? { songRef: entry.songRef } : {}),
    ...(queue.kind === "playlist"
      ? {
          playlistId: queue.id,
          playlistTitle: queue.title,
          ...(entry.entryId ? { entryId: entry.entryId } : {}),
          queueIndex: index,
          queueCount: queue.entries.length,
        }
      : {}),
  };
  playbackState.entryData = undefined;
  playbackState.scoreTimeline = undefined;
  playbackState.scoreKey = "";
  playbackState.currentVoices = [];

  try {
    const loaded = await entry.load({ engine, signal: controller.signal });
    if (generation !== queueGeneration || queue !== activeQueue) return false;
    if (loaded.title && playbackState.item?.title !== loaded.title) {
      playbackState.item = {
        ...playbackState.item,
        title: loaded.title,
      };
    }
    playbackState.entryData = loaded.data;
    playbackState.scoreKey = loaded.scoreKey ?? "";
    playbackState.scoreTimeline = loaded.scoreTimeline;
    playbackState.currentVoices = [...(loaded.voices ?? [])];
    if (queue.kind === "playlist") {
      addPlaylistVoices(loaded.voices ?? []);
    }
    playbackState.itemLoading = false;
    if (queue.kind === "playlist") {
      void prewarmPlaylistEntry(queue, index + 1, generation);
    }
    if (autoplay) await engine.play(0).catch(() => undefined);
    return true;
  } catch {
    if (generation !== queueGeneration || queue !== activeQueue) return false;
    playbackState.itemLoading = false;
    if (queue.kind === "playlist" && entry.entryId) {
      skippedPlaylistEntries.add(entry.entryId);
      playbackState.skippedSongs = skippedPlaylistEntries.size;
    }
    return false;
  } finally {
    if (generation === queueGeneration) {
      if (queueLoadController === controller) queueLoadController = undefined;
      queueTransitioning = false;
    }
  }
}

function loadQueueIndex(index: number, autoplay: boolean): Promise<boolean> {
  const queue = activeQueue;
  const entry = queue?.entries[index];
  if (!queue || !entry) return Promise.resolve(false);
  queueLoadController?.abort();
  const controller = new AbortController();
  queueLoadController = controller;
  const generation = ++queueGeneration;
  const promise = loadQueueIndexInternal(
    queue,
    index,
    autoplay,
    generation,
    controller,
  );
  activeItemLoadKey = entry.key;
  activeItemLoadPromise = promise;
  void promise.finally(() => {
    if (activeItemLoadPromise === promise) {
      activeItemLoadPromise = undefined;
      activeItemLoadKey = "";
    }
  });
  return promise;
}

async function playQueueIndex(
  index: number,
  autoplay: boolean,
): Promise<boolean> {
  const queue = activeQueue;
  if (!queue) return false;
  for (let cursor = index; cursor < queue.entries.length; cursor += 1) {
    const expectedGeneration = queueGeneration + 1;
    if (await loadQueueIndex(cursor, autoplay)) return true;
    if (queueGeneration !== expectedGeneration) return false;
    if (!autoplay) return false;
  }
  playbackState.queueEnded = true;
  return false;
}

async function startPlaybackQueue(
  queue: ActiveQueue,
  startIndex: number,
  autoplay: boolean,
): Promise<boolean> {
  if (!queue.entries.length) return false;
  clearQueueState();
  activeQueue = queue;
  playbackState.playlistActive = queue.kind === "playlist";
  if (queue.kind === "playlist") {
    playbackState.voiceSettings = loadPlaylistVoiceSettings(queue.id);
  }
  if (autoplay) await engine.unlockAudio().catch(() => undefined);
  const started = await playQueueIndex(
    Math.max(0, Math.min(startIndex, queue.entries.length - 1)),
    autoplay,
  );
  if (queue.kind === "playlist" && queue === activeQueue) {
    const scanGeneration = ++voiceScanGeneration;
    void scanPlaylistVoices(queue, scanGeneration);
  }
  return started;
}

export async function startSongPlayback(
  options: StartSongPlaybackOptions,
): Promise<SongPlaybackStartResult> {
  const key = standalonePlaybackKey(options.library, options.path);
  const songRef = { library: options.library, path: options.path };
  const current = playbackState.item;
  if (current?.key === key && !options.reload) {
    updateCurrentItemMetadata(key, {
      title: options.title,
      returnHref: options.returnHref,
    });
    if (activeItemLoadKey === key && activeItemLoadPromise) {
      await activeItemLoadPromise;
    }
    if (options.autoplay && playbackState.item?.key === key) {
      await engine.play().catch(() => undefined);
    }
    return "attached";
  }
  if (
    playbackItemMatchesSong(current, options.library, options.path) &&
    !options.force &&
    !options.reload
  ) {
    return "active-in-queue";
  }
  if (current && !options.force && !options.reload) return "blocked";

  const queue: ActiveQueue = {
    id: key,
    title: options.title,
    kind: "song",
    entries: [],
  };
  queue.entries = [
    {
      key,
      kind: "song",
      title: options.title,
      returnHref: options.returnHref,
      songRef,
      load: options.load,
    },
  ];
  const started = await startPlaybackQueue(queue, 0, options.autoplay === true);
  return started ? "started" : "failed";
}

export async function startPlaylistPlayback(
  options: StartPlaylistPlaybackOptions,
): Promise<void> {
  if (!options.entries.length) return;
  const playlist: ActiveQueue = {
    id: options.playlistId,
    title: options.playlistTitle,
    kind: "playlist",
    entries: [],
    sourceEntries: options.entries,
  };
  playlist.entries = options.entries.map((entry, index) => ({
    key: `playlist\0${playlist.id}\0${entry.entryId}`,
    kind: "playlist-entry",
    title: entry.title,
    returnHref: entry.returnHref,
    ...(entry.songRef ? { songRef: entry.songRef } : {}),
    entryId: entry.entryId,
    load: (context) => loadPlaylistEntryIntoEngine(playlist, index, context),
  }));
  await startPlaybackQueue(playlist, options.startIndex, true);
}

export function playlistPlaybackActiveFor(playlistId: string): boolean {
  return playbackState.playlistActive && activeQueue?.id === playlistId;
}

export function togglePlaylistLoop(): void {
  playbackState.playlistLoop = !playbackState.playlistLoop;
}

function handleQueueEnded(): void {
  if (queueTransitioning) return;
  queueTransitioning = true;
  engine.pause();
  if (playbackState.scoreTimeline) {
    engine.seek(playbackState.scoreTimeline.duration);
  }
  playbackState.queueEnded = true;
  queueTransitioning = false;
}

function handleEngineState(state: MultitrackState): void {
  playbackState.mt = state;
  const queue = activeQueue;
  const item = playbackState.item;
  const timeline = playbackState.scoreTimeline;
  if (
    !queue ||
    queue.kind !== "playlist" ||
    !item ||
    item.kind !== "playlist-entry" ||
    !state.playing ||
    !timeline ||
    queueTransitioning ||
    state.loop?.enabled
  ) {
    return;
  }
  if (state.currentTime < timeline.duration) return;
  const index = item.queueIndex ?? -1;
  queueTransitioning = true;
  if (index + 1 >= queue.entries.length) {
    if (!playbackState.playlistLoop) {
      queueTransitioning = false;
      handleQueueEnded();
      return;
    }
    void playQueueIndex(0, true).finally(() => {
      queueTransitioning = false;
    });
    return;
  }
  void playQueueIndex(index + 1, true).finally(() => {
    queueTransitioning = false;
  });
}

engine.subscribe(handleEngineState);

export function playbackPlayPause(): void {
  if (!playbackState.item) return;
  if (playbackState.mt.playing) {
    engine.pause();
    return;
  }
  if (
    playbackState.queueEnded &&
    playbackState.scoreTimeline &&
    playbackState.mt.currentTime >= playbackState.scoreTimeline.duration
  ) {
    engine.seek(0);
    playbackState.queueEnded = false;
  }
  void engine.play().catch(() => undefined);
}

export function playbackSeek(time: number): void {
  engine.seek(time);
}

export async function playbackNextSong(): Promise<void> {
  const queue = activeQueue;
  const index = playbackState.item?.queueIndex;
  if (!queue || queue.kind !== "playlist" || index === undefined) return;
  await playQueueIndex(index + 1, true);
}

async function playPreviousPlaylistIndex(
  index: number,
  autoplay: boolean,
): Promise<boolean> {
  const queue = activeQueue;
  if (!queue) return false;
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    const expectedGeneration = queueGeneration + 1;
    if (await loadQueueIndex(cursor, autoplay)) return true;
    if (queueGeneration !== expectedGeneration) return false;
    if (!autoplay) return false;
  }
  return false;
}

export async function playbackPreviousSong(): Promise<void> {
  const queue = activeQueue;
  const index = playbackState.item?.queueIndex;
  if (!queue || queue.kind !== "playlist" || index === undefined) return;
  if (playbackState.mt.currentTime > 3 || index === 0) {
    engine.seek(0);
    return;
  }
  await playPreviousPlaylistIndex(index - 1, true);
}

export function stopGlobalPlayback(): void {
  clearQueueState();
  engine.stop();
  engine.clearTracks();
}

function persistVoiceSettings(): void {
  if (activeQueue?.kind !== "playlist") return;
  savePlaylistVoiceSettings(activeQueue.id, playbackState.voiceSettings);
}

function applyVoiceSettingsToLoadedTracks(): void {
  const voices = playbackState.currentVoices;
  if (!voices.length) return;
  for (const track of engine.getState().tracks) {
    if (track.generated !== "abc-score") continue;
    const voice = voices.find(
      (item) => generatedScoreTrackId(item.index) === track.id,
    );
    if (!voice) continue;
    const base = generatedScoreTrackConfig(voice);
    const effective = applyPlaylistVoiceSettings(
      voice,
      base,
      voices,
      playbackState.voiceSettings,
    );
    engine.setTrackConfig(track.id, {
      gain: effective.gain,
      mute: effective.mute,
      solo: effective.solo,
    });
  }
}

function updateVoiceSettings(
  update: (settings: PlaylistVoiceSettings) => PlaylistVoiceSettings,
): void {
  if (activeQueue?.kind !== "playlist") return;
  playbackState.voiceSettings = update(playbackState.voiceSettings);
  persistVoiceSettings();
  applyVoiceSettingsToLoadedTracks();
}

export function setPlaylistVoiceMode(mode: PlaylistVoiceMode): void {
  updateVoiceSettings((settings) => ({ ...settings, mode }));
}

export function togglePlaylistVoiceSelection(name: string): void {
  updateVoiceSettings((settings) => ({
    ...settings,
    selectedVoices: settings.selectedVoices.includes(name)
      ? settings.selectedVoices.filter((voice) => voice !== name)
      : [...settings.selectedVoices, name],
  }));
}

export function updatePlaylistVoiceRow(
  name: string,
  patch: Partial<PlaylistVoiceRowSettings>,
): void {
  updateVoiceSettings((settings) => {
    const currentRow = settings.voices[name] ?? {
      gain: 1,
      mute: false,
      solo: false,
    };
    return {
      ...settings,
      voices: {
        ...settings.voices,
        [name]: { ...currentRow, ...patch },
      },
    };
  });
}
