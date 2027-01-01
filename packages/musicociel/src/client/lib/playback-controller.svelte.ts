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

export interface PlaybackItem {
  key: string;
  kind: "song" | "playlist-entry";
  title: string;
  returnHref: string;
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

interface PreparedPlaylistEntry {
  key: string;
  abcSource: string;
  audioTransposition: number;
  title?: string;
  prepared: PreparedScorePlayback;
}

interface ActivePlaylist {
  id: string;
  title: string;
  entries: readonly PlaylistPlaybackEntry[];
}

const engine = new MultitrackEngine();

export const playbackState = $state({
  mt: engine.getState() as MultitrackState,
  item: undefined as PlaybackItem | undefined,
  scoreTimeline: undefined as AbcPlaybackTimeline | undefined,
  scoreKey: "",
  currentVoices: [] as ScorePlaybackVoice[],
  playlistVoices: [] as string[],
  playlistActive: false,
  playlistEnded: false,
  playlistLoading: false,
  skippedSongs: 0,
  voiceSettings: defaultPlaylistVoiceSettings() as PlaylistVoiceSettings,
});

let activePlaylist: ActivePlaylist | undefined;
let playlistGeneration = 0;
let playlistLoadController: AbortController | undefined;
let voiceScanGeneration = 0;
let playlistTransitioning = false;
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

function clearPlaylistState(): void {
  activePlaylist = undefined;
  playlistLoadController?.abort();
  playlistLoadController = undefined;
  playlistGeneration += 1;
  voiceScanGeneration += 1;
  playlistTransitioning = false;
  preparedPlaylistEntries.clear();
  preparingPlaylistEntries.clear();
  skippedPlaylistEntries.clear();
  playbackState.playlistActive = false;
  playbackState.playlistEnded = false;
  playbackState.playlistLoading = false;
  playbackState.playlistVoices = [];
  playbackState.currentVoices = [];
  playbackState.skippedSongs = 0;
}

export function standalonePlaybackKey(library: string, path: string): string {
  return `song\0${library}\0${path}`;
}

export function adoptStandalonePlayback(
  item: Omit<PlaybackItem, "kind">,
  options: { force?: boolean } = {},
): boolean {
  const key = item.key;
  if (playbackState.item?.key === key) {
    if (
      playbackState.item.title !== item.title ||
      playbackState.item.returnHref !== item.returnHref
    ) {
      playbackState.item = {
        ...playbackState.item,
        title: item.title,
        returnHref: item.returnHref,
      };
    }
    return true;
  }
  if (!options.force && playbackState.item) return false;
  clearPlaylistState();
  playbackState.item = { ...item, kind: "song" };
  playbackState.scoreTimeline = undefined;
  playbackState.scoreKey = "";
  playbackState.currentVoices = [];
  return true;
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
  playlist: ActivePlaylist,
  index: number,
): Promise<PreparedPlaylistEntry> {
  const cached = preparedPlaylistEntries.get(index);
  if (cached) return cached;
  const inFlight = preparingPlaylistEntries.get(index);
  if (inFlight) return inFlight;
  const promise = (async () => {
    const entry = playlist.entries[index];
    if (!entry) throw new Error("Playlist entry is unavailable");
    const loaded = await entry.loadSong();
    const abcSource = abcScoreSourceFromSong(loaded.song);
    if (!abcSource.trim()) throw new Error("Playlist entry has no ABC score");
    const prepared = await prepareScorePlayback(
      abcSource,
      loaded.audioTransposition,
    );
    if (playlist !== activePlaylist) {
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
  playlist: ActivePlaylist,
  index: number,
  generation: number,
): Promise<void> {
  if (!playlist.entries[index]) return;
  try {
    const prepared = await preparePlaylistEntry(playlist, index);
    if (generation !== playlistGeneration) return;
    await prewarmPreparedScoreTracks(prepared.prepared);
  } catch {
    // Entries that cannot be rendered are skipped when reached.
  }
}

async function scanPlaylistVoices(
  playlist: ActivePlaylist,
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

async function loadPlaylistIndex(
  index: number,
  autoplay: boolean,
): Promise<boolean> {
  const playlist = activePlaylist;
  if (!playlist) return false;
  const entry = playlist.entries[index];
  if (!entry) return false;
  playlistLoadController?.abort();
  const controller = new AbortController();
  playlistLoadController = controller;
  const generation = ++playlistGeneration;
  playlistTransitioning = true;
  playbackState.playlistLoading = true;
  playbackState.playlistEnded = false;
  engine.pause();
  engine.clearTracks();
  playbackState.item = {
    key: `playlist\0${playlist.id}\0${entry.entryId}`,
    kind: "playlist-entry",
    title: entry.title,
    returnHref: entry.returnHref,
    playlistId: playlist.id,
    playlistTitle: playlist.title,
    entryId: entry.entryId,
    queueIndex: index,
    queueCount: playlist.entries.length,
  };
  playbackState.scoreTimeline = undefined;
  playbackState.scoreKey = "";
  playbackState.currentVoices = [];

  try {
    const preparedEntry = await preparePlaylistEntry(playlist, index);
    if (generation !== playlistGeneration) return false;
    const timeline = await installPreparedGeneratedScoreTracks(
      engine,
      preparedEntry.prepared,
      controller.signal,
      [],
      (voice, config, voices) =>
        applyPlaylistVoiceSettings(
          voice,
          config,
          voices,
          playbackState.voiceSettings,
        ),
    );
    if (generation !== playlistGeneration) return false;
    if (
      preparedEntry.title &&
      playbackState.item?.title !== preparedEntry.title
    ) {
      playbackState.item = {
        ...playbackState.item,
        title: preparedEntry.title,
      };
    }
    playbackState.scoreKey = preparedEntry.key;
    playbackState.scoreTimeline = timeline;
    playbackState.currentVoices = preparedEntry.prepared.voices;
    addPlaylistVoices(preparedEntry.prepared.voices);
    playbackState.playlistLoading = false;
    void prewarmPlaylistEntry(playlist, index + 1, generation);
    if (autoplay) await engine.play(0);
    return true;
  } catch {
    if (generation !== playlistGeneration) return false;
    playbackState.playlistLoading = false;
    skippedPlaylistEntries.add(entry.entryId);
    playbackState.skippedSongs = skippedPlaylistEntries.size;
    return false;
  } finally {
    if (generation === playlistGeneration) {
      if (playlistLoadController === controller)
        playlistLoadController = undefined;
      playlistTransitioning = false;
    }
  }
}

async function playPlaylistIndex(
  index: number,
  autoplay: boolean,
): Promise<boolean> {
  const playlist = activePlaylist;
  if (!playlist) return false;
  for (let cursor = index; cursor < playlist.entries.length; cursor += 1) {
    if (await loadPlaylistIndex(cursor, autoplay)) return true;
    if (!autoplay) return false;
  }
  playbackState.playlistEnded = true;
  return false;
}

export async function startPlaylistPlayback(
  options: StartPlaylistPlaybackOptions,
): Promise<void> {
  if (!options.entries.length) return;
  clearPlaylistState();
  const playlist = {
    id: options.playlistId,
    title: options.playlistTitle,
    entries: options.entries,
  };
  activePlaylist = playlist;
  playbackState.playlistActive = true;
  playbackState.voiceSettings = loadPlaylistVoiceSettings(options.playlistId);
  await engine.unlockAudio();
  await playPlaylistIndex(
    Math.max(0, Math.min(options.startIndex, options.entries.length - 1)),
    true,
  );
  const scanGeneration = ++voiceScanGeneration;
  void scanPlaylistVoices(playlist, scanGeneration);
}

export function playlistPlaybackActiveFor(playlistId: string): boolean {
  return playbackState.playlistActive && activePlaylist?.id === playlistId;
}

function handlePlaylistEnded(): void {
  if (playlistTransitioning) return;
  playlistTransitioning = true;
  engine.pause();
  if (playbackState.scoreTimeline) {
    engine.seek(playbackState.scoreTimeline.duration);
  }
  playbackState.playlistEnded = true;
  playlistTransitioning = false;
}

function handleEngineState(state: MultitrackState): void {
  playbackState.mt = state;
  const playlist = activePlaylist;
  const item = playbackState.item;
  const timeline = playbackState.scoreTimeline;
  if (
    !playlist ||
    !item ||
    item.kind !== "playlist-entry" ||
    !state.playing ||
    !timeline ||
    playlistTransitioning ||
    state.loop?.enabled
  ) {
    return;
  }
  if (state.currentTime < timeline.duration) return;
  const index = item.queueIndex ?? -1;
  playlistTransitioning = true;
  if (index + 1 >= playlist.entries.length) {
    playlistTransitioning = false;
    handlePlaylistEnded();
    return;
  }
  void playPlaylistIndex(index + 1, true).finally(() => {
    playlistTransitioning = false;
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
    playbackState.playlistEnded &&
    playbackState.scoreTimeline &&
    playbackState.mt.currentTime >= playbackState.scoreTimeline.duration
  ) {
    engine.seek(0);
    playbackState.playlistEnded = false;
  }
  void engine.play();
}

export function playbackSeek(time: number): void {
  engine.seek(time);
}

export async function playbackNextSong(): Promise<void> {
  const playlist = activePlaylist;
  const index = playbackState.item?.queueIndex;
  if (!playlist || index === undefined) return;
  await playPlaylistIndex(index + 1, true);
}

async function playPreviousPlaylistIndex(
  index: number,
  autoplay: boolean,
): Promise<boolean> {
  const playlist = activePlaylist;
  if (!playlist) return false;
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    if (await loadPlaylistIndex(cursor, autoplay)) return true;
    if (!autoplay) return false;
  }
  return false;
}

export async function playbackPreviousSong(): Promise<void> {
  const playlist = activePlaylist;
  const index = playbackState.item?.queueIndex;
  if (!playlist || index === undefined) return;
  if (playbackState.mt.currentTime > 3 || index === 0) {
    engine.seek(0);
    return;
  }
  await playPreviousPlaylistIndex(index - 1, true);
}

export function stopGlobalPlayback(): void {
  clearPlaylistState();
  playbackState.item = undefined;
  playbackState.scoreTimeline = undefined;
  playbackState.scoreKey = "";
  engine.stop();
  engine.clearTracks();
}

function persistVoiceSettings(): void {
  if (!activePlaylist) return;
  savePlaylistVoiceSettings(activePlaylist.id, playbackState.voiceSettings);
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
  if (!activePlaylist) return;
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
