import type { ChordProSong } from "@musicociel/chordpro";
import { LfsBlobCache } from "@musicociel/git-lfs/client";
import type {
  MultitrackEngine,
  SectionMarker,
  SpatialMode,
  TrackConfig,
} from "@musicociel/multitrack";
import type { AbcPlaybackTimeline } from "../../core/abc-playback.js";
import { hasLibraryRight, loadApiConfig } from "./api.js";
import {
  installGeneratedScoreTrack,
  removeGeneratedScoreTrack,
} from "./generated-score-track.js";
import { abcScoreSourceFromSong } from "./score-playback.js";
import { isLocalLibraryId } from "./local-repositories.js";
import { LocalTrackStore, type LoadedSongMultitrack } from "./local-tracks.js";
import { repositories } from "./repositories.js";
import {
  fetchSharedTrackBlob,
  loadSharedArrangement,
  type LoadedSharedArrangement,
} from "./shared-tracks.js";

export interface SongArrangementPlaybackData {
  kind: "song-arrangement";
  library: string;
  path: string;
  canEdit: boolean;
  hasLocalDraft: boolean;
  latencyMs: number | undefined;
  spatialMode: SpatialMode;
  trackBlobs: Record<string, Blob>;
  trackFileNames: Record<string, string>;
  sharedArrangement: LoadedSharedArrangement | null;
  sharedTrackRefs: Record<
    string,
    { repoPath: string; oid?: string; size?: number }
  >;
  sharedTrackIds: Record<string, boolean>;
  generatedScoreBaseConfigs: TrackConfig[];
  markers: SectionMarker[];
  trackLoadErrors: number;
}

let sharedTrackStore: LocalTrackStore | undefined;
let sharedLfsCache: LfsBlobCache | undefined;

export function getSongArrangementTrackStore(): LocalTrackStore {
  sharedTrackStore ??= new LocalTrackStore();
  return sharedTrackStore;
}

export function getSongArrangementLfsCache(): LfsBlobCache | undefined {
  if (typeof indexedDB === "undefined") return undefined;
  sharedLfsCache ??= new LfsBlobCache();
  return sharedLfsCache;
}

function abortError(): Error {
  const error = new Error("Song arrangement loading was aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function hasLocalDraft(
  loaded: LoadedSongMultitrack | undefined,
): loaded is LoadedSongMultitrack {
  return Boolean(
    loaded &&
    (loaded.tracks.length > 0 ||
      loaded.generatedTracks.length > 0 ||
      loaded.markers.length > 0),
  );
}

export interface SongArrangementScoreInput {
  source: ChordProSong | undefined;
  audioTransposition: number;
}

export interface SongArrangementLoadResult {
  data: SongArrangementPlaybackData;
  scoreKey?: string;
  scoreTimeline?: AbcPlaybackTimeline;
}

export async function installSongArrangementGeneratedScore(options: {
  engine: MultitrackEngine;
  source: ChordProSong;
  audioTransposition: number;
  signal: AbortSignal;
  baseConfigs: readonly TrackConfig[];
}): Promise<{ key: string; timeline: AbcPlaybackTimeline | undefined }> {
  const abcSource = abcScoreSourceFromSong(options.source);
  if (!abcSource) {
    removeGeneratedScoreTrack(options.engine);
    return { key: "", timeline: undefined };
  }
  const key = `${options.audioTransposition}\n${abcSource}`;
  try {
    const timeline = await installGeneratedScoreTrack(
      options.engine,
      abcSource,
      options.audioTransposition,
      options.signal,
      options.baseConfigs,
    );
    return { key, timeline };
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    // Generated mixer tracks carry rendering errors without discarding the arrangement.
    return { key: "", timeline: undefined };
  }
}

export async function loadSongArrangement(options: {
  library: string;
  path: string;
  engine: MultitrackEngine;
  signal: AbortSignal;
  getScore?: () =>
    SongArrangementScoreInput | Promise<SongArrangementScoreInput>;
}): Promise<SongArrangementLoadResult> {
  const { library, path, engine, signal } = options;
  throwIfAborted(signal);
  const data: SongArrangementPlaybackData = {
    kind: "song-arrangement",
    library,
    path,
    canEdit: false,
    hasLocalDraft: false,
    latencyMs: undefined,
    spatialMode: "stereo",
    trackBlobs: {},
    trackFileNames: {},
    sharedArrangement: null,
    sharedTrackRefs: {},
    sharedTrackIds: {},
    generatedScoreBaseConfigs: [],
    markers: [],
    trackLoadErrors: 0,
  };

  try {
    if (isLocalLibraryId(library)) {
      const backend = await repositories.get(library);
      throwIfAborted(signal);
      data.canEdit = Boolean(
        backend && backend.capabilities.write && backend.kind !== "local-files",
      );
    } else {
      const apiConfig = await loadApiConfig().catch(() => undefined);
      throwIfAborted(signal);
      data.canEdit = apiConfig
        ? hasLibraryRight(apiConfig.roles.libraries, library, "editor")
        : false;
    }
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    data.canEdit = false;
  }

  let localLoaded: LoadedSongMultitrack | undefined;
  try {
    localLoaded = await getSongArrangementTrackStore().loadSong(library, path);
    throwIfAborted(signal);
    data.latencyMs = localLoaded.latencyMs;
    data.spatialMode = localLoaded.spatialMode;
    engine.setSpatialMode(localLoaded.spatialMode);
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    // Local tracks are optional; shared arrangements may still be available.
  }

  try {
    const shared = await loadSharedArrangement(library, path);
    throwIfAborted(signal);
    data.sharedArrangement = shared;
    data.generatedScoreBaseConfigs = shared?.generatedTracks ?? [];
    if (shared) {
      const nextRefs: typeof data.sharedTrackRefs = {};
      const nextIds: Record<string, boolean> = {};
      for (const item of shared.tracks) {
        nextRefs[item.config.id] = {
          repoPath: item.repoPath,
          ...(item.oid ? { oid: item.oid } : {}),
          ...(item.size !== undefined ? { size: item.size } : {}),
        };
        nextIds[item.config.id] = true;
      }
      data.sharedTrackRefs = nextRefs;
      data.sharedTrackIds = nextIds;
    }
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    // Offline or unavailable shared arrangements fall back to local drafts.
  }

  if (hasLocalDraft(localLoaded)) {
    data.hasLocalDraft = true;
    if (localLoaded.generatedTracks.length > 0) {
      data.generatedScoreBaseConfigs = localLoaded.generatedTracks;
    }
    data.markers = localLoaded.markers;
    engine.setMarkers(localLoaded.markers);
    for (const item of localLoaded.tracks) {
      throwIfAborted(signal);
      data.trackBlobs[item.config.id] = item.blob;
      const loaded = await engine.loadTrack(item.config, item.blob);
      if (loaded.error) data.trackLoadErrors += 1;
    }
  } else if (data.sharedArrangement) {
    data.markers = data.sharedArrangement.markers;
    engine.setMarkers(data.sharedArrangement.markers);
    const cache = getSongArrangementLfsCache();
    for (const item of data.sharedArrangement.tracks) {
      throwIfAborted(signal);
      try {
        const blob = await fetchSharedTrackBlob(
          library,
          item.repoPath,
          item.oid,
          cache,
        );
        throwIfAborted(signal);
        data.trackBlobs[item.config.id] = blob;
        const loaded = await engine.loadTrack(item.config, blob);
        if (loaded.error) data.trackLoadErrors += 1;
      } catch (cause) {
        if (cause instanceof Error && cause.name === "AbortError") throw cause;
        data.trackLoadErrors += 1;
      }
    }
  }

  const score = await options.getScore?.();
  throwIfAborted(signal);
  if (score?.source) {
    const rendered = await installSongArrangementGeneratedScore({
      engine,
      source: score.source,
      audioTransposition: score.audioTransposition,
      signal,
      baseConfigs: data.generatedScoreBaseConfigs,
    });
    throwIfAborted(signal);
    return {
      data,
      ...(rendered.key ? { scoreKey: rendered.key } : {}),
      ...(rendered.timeline ? { scoreTimeline: rendered.timeline } : {}),
    };
  }
  return { data };
}

export function isSongArrangementPlaybackData(
  value: unknown,
  library: string,
  path: string,
): value is SongArrangementPlaybackData {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as SongArrangementPlaybackData).kind === "song-arrangement" &&
    (value as SongArrangementPlaybackData).library === library &&
    (value as SongArrangementPlaybackData).path === path
  );
}
