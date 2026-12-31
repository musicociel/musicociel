import {
  clampGain,
  clampOffset,
  clampPan,
  MIN_CLIP_DURATION,
  sortMarkers,
  type SectionMarker,
  type SpatialMode,
  type TrackClip,
  type TrackConfig,
} from "@musicociel/multitrack";
import { transactionResult } from "./storage.js";

interface StoredSongMultitrack {
  key: string;
  library: string;
  path: string;
  tracks: TrackConfig[];
  generatedTracks?: TrackConfig[];
  markers: SectionMarker[];
  latencyMs?: number;
  spatialMode?: SpatialMode;
  updatedAt: number;
}

interface StoredTrackBlob {
  key: string;
  songKey: string;
  trackId: string;
  blob: Blob;
}

export interface LoadedTrackRecord {
  config: TrackConfig;
  blob: Blob;
  mimeType: string;
}

export interface LoadedSongMultitrack {
  tracks: LoadedTrackRecord[];
  generatedTracks: TrackConfig[];
  markers: SectionMarker[];
  latencyMs: number | undefined;
  spatialMode: SpatialMode;
}

function songKey(library: string, path: string): string {
  return `${library}\0${path}`;
}

function blobKey(library: string, path: string, trackId: string): string {
  return `${library}\0${path}\0${trackId}`;
}

function normalizeClips(
  clips: readonly TrackClip[] | undefined,
): TrackClip[] | undefined {
  if (!Array.isArray(clips)) return undefined;
  const cleaned = clips
    .filter(
      (clip) =>
        clip &&
        typeof clip.id === "string" &&
        Number.isFinite(clip.start) &&
        Number.isFinite(clip.trimStart) &&
        Number.isFinite(clip.duration) &&
        clip.duration >= MIN_CLIP_DURATION,
    )
    .map((clip) => ({
      id: clip.id,
      start: clampOffset(clip.start),
      trimStart: Math.max(0, Math.round(clip.trimStart * 1000) / 1000),
      duration: Math.max(
        MIN_CLIP_DURATION,
        Math.round(clip.duration * 1000) / 1000,
      ),
    }));
  return cleaned;
}

function normalizeTrackConfig(config: TrackConfig): TrackConfig {
  const clips = normalizeClips(config.clips);
  return {
    id: config.id,
    name: config.name,
    gain: clampGain(config.gain),
    pan: clampPan(config.pan),
    mute: Boolean(config.mute),
    solo: Boolean(config.solo),
    offset:
      clips && clips.length > 0
        ? clampOffset(clips[0]!.start)
        : clampOffset(config.offset),
    ...(clips !== undefined ? { clips } : {}),
    ...(config.generated !== undefined ? { generated: config.generated } : {}),
  };
}

function normalizeGeneratedTrackConfigs(
  tracks: readonly TrackConfig[] | undefined,
): TrackConfig[] {
  return (tracks ?? [])
    .filter((track) => track.generated === "abc-score")
    .map((track) => ({
      id: track.id,
      name: track.name,
      gain: clampGain(track.gain),
      pan: clampPan(track.pan),
      mute: Boolean(track.mute),
      solo: Boolean(track.solo),
      offset: clampOffset(track.offset),
      generated: "abc-score" as const,
    }));
}

export class LocalTrackStore {
  private databasePromise: Promise<IDBDatabase>;

  constructor(databaseName = "musicociel-local-tracks") {
    this.databasePromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      const request = indexedDB.open(databaseName, 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        // Pre-release schema changes discard incompatible browser data.
        for (const name of ["songs", "blobs"]) {
          if (database.objectStoreNames.contains(name)) {
            database.deleteObjectStore(name);
          }
        }
        database.createObjectStore("songs", { keyPath: "key" });
        database.createObjectStore("blobs", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open local track store"));
    });
  }

  async loadSong(library: string, path: string): Promise<LoadedSongMultitrack> {
    const database = await this.databasePromise;
    const key = songKey(library, path);
    const metaTx = database.transaction("songs", "readonly");
    const song = (await transactionResult(
      metaTx,
      metaTx.objectStore("songs").get(key),
    )) as StoredSongMultitrack | undefined;
    if (!song) {
      return {
        tracks: [],
        generatedTracks: [],
        markers: [],
        latencyMs: undefined,
        spatialMode: "stereo",
      };
    }

    const tracks: LoadedTrackRecord[] = [];
    for (const track of song.tracks) {
      const blobTx = database.transaction("blobs", "readonly");
      const storedBlob = (await transactionResult(
        blobTx,
        blobTx.objectStore("blobs").get(blobKey(library, path, track.id)),
      )) as StoredTrackBlob | undefined;
      if (!storedBlob) continue;
      const mimeType = storedBlob.blob.type || "audio/webm";
      tracks.push({
        config: normalizeTrackConfig(track),
        blob: storedBlob.blob,
        mimeType,
      });
    }

    return {
      tracks,
      generatedTracks: normalizeGeneratedTrackConfigs(song.generatedTracks),
      markers: sortMarkers(song.markers ?? []),
      latencyMs:
        typeof song.latencyMs === "number" && Number.isFinite(song.latencyMs)
          ? song.latencyMs
          : undefined,
      spatialMode: song.spatialMode === "hrtf" ? "hrtf" : "stereo",
    };
  }

  async addTrack(
    library: string,
    path: string,
    config: TrackConfig,
    blob: Blob,
  ): Promise<void> {
    const database = await this.databasePromise;
    const key = songKey(library, path);
    const normalized = normalizeTrackConfig(config);
    const existing = await this.getSongRecord(database, library, path);
    const tracks = [
      ...existing.tracks.filter((item) => item.id !== normalized.id),
      normalized,
    ];
    const nextSong: StoredSongMultitrack = {
      ...existing,
      tracks,
      updatedAt: Date.now(),
    };
    const nextBlob: StoredTrackBlob = {
      key: blobKey(library, path, normalized.id),
      songKey: key,
      trackId: normalized.id,
      blob: blob.type ? blob : new Blob([blob], { type: "audio/webm" }),
    };

    const tx = database.transaction(["songs", "blobs"], "readwrite");
    tx.objectStore("blobs").put(nextBlob);
    await transactionResult(tx, tx.objectStore("songs").put(nextSong));
  }

  async updateTrack(
    library: string,
    path: string,
    trackId: string,
    patch: Partial<Omit<TrackConfig, "id">>,
  ): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const index = existing.tracks.findIndex((item) => item.id === trackId);
    if (index < 0) return;
    const current = existing.tracks[index]!;
    const updated = normalizeTrackConfig({
      ...current,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.gain !== undefined ? { gain: patch.gain } : {}),
      ...(patch.pan !== undefined ? { pan: patch.pan } : {}),
      ...(patch.mute !== undefined ? { mute: patch.mute } : {}),
      ...(patch.solo !== undefined ? { solo: patch.solo } : {}),
      ...(patch.offset !== undefined ? { offset: patch.offset } : {}),
      ...(patch.clips !== undefined ? { clips: patch.clips } : {}),
    });
    const tracks = [...existing.tracks];
    tracks[index] = updated;
    const tx = database.transaction("songs", "readwrite");
    await transactionResult(
      tx,
      tx.objectStore("songs").put({
        ...existing,
        tracks,
        updatedAt: Date.now(),
      } satisfies StoredSongMultitrack),
    );
  }

  async deleteTrack(
    library: string,
    path: string,
    trackId: string,
  ): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const tracks = existing.tracks.filter((item) => item.id !== trackId);
    const tx = database.transaction(["songs", "blobs"], "readwrite");
    tx.objectStore("blobs").delete(blobKey(library, path, trackId));
    await transactionResult(
      tx,
      tx.objectStore("songs").put({
        ...existing,
        tracks,
        updatedAt: Date.now(),
      } satisfies StoredSongMultitrack),
    );
  }

  async saveGeneratedTracks(
    library: string,
    path: string,
    generatedTracks: readonly TrackConfig[],
  ): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const normalized = normalizeGeneratedTrackConfigs(generatedTracks);
    const next: StoredSongMultitrack = {
      ...existing,
      updatedAt: Date.now(),
    };
    if (normalized.length > 0) next.generatedTracks = normalized;
    else delete next.generatedTracks;
    const tx = database.transaction("songs", "readwrite");
    await transactionResult(tx, tx.objectStore("songs").put(next));
  }

  async saveMarkers(
    library: string,
    path: string,
    markers: readonly SectionMarker[],
  ): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const tx = database.transaction("songs", "readwrite");
    await transactionResult(
      tx,
      tx.objectStore("songs").put({
        ...existing,
        markers: sortMarkers(markers),
        updatedAt: Date.now(),
      } satisfies StoredSongMultitrack),
    );
  }

  async saveLatencyMs(
    library: string,
    path: string,
    latencyMs: number | undefined,
  ): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const next: StoredSongMultitrack = {
      key: existing.key,
      library: existing.library,
      path: existing.path,
      tracks: existing.tracks,
      markers: existing.markers,
      updatedAt: Date.now(),
      ...(existing.generatedTracks
        ? { generatedTracks: existing.generatedTracks }
        : {}),
      ...(existing.spatialMode ? { spatialMode: existing.spatialMode } : {}),
      ...(latencyMs !== undefined && Number.isFinite(latencyMs)
        ? { latencyMs }
        : {}),
    };
    const tx = database.transaction("songs", "readwrite");
    await transactionResult(tx, tx.objectStore("songs").put(next));
  }

  async saveSpatialMode(
    library: string,
    path: string,
    spatialMode: SpatialMode,
  ): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const tx = database.transaction("songs", "readwrite");
    await transactionResult(
      tx,
      tx.objectStore("songs").put({
        ...existing,
        spatialMode: spatialMode === "hrtf" ? "hrtf" : "stereo",
        updatedAt: Date.now(),
      } satisfies StoredSongMultitrack),
    );
  }

  async clearSongDraft(library: string, path: string): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const tx = database.transaction(["songs", "blobs"], "readwrite");
    for (const track of existing.tracks) {
      tx.objectStore("blobs").delete(blobKey(library, path, track.id));
    }
    const next: StoredSongMultitrack = {
      key: existing.key,
      library,
      path,
      tracks: [],
      markers: [],
      updatedAt: Date.now(),
      ...(existing.latencyMs !== undefined
        ? { latencyMs: existing.latencyMs }
        : {}),
      ...(existing.spatialMode ? { spatialMode: existing.spatialMode } : {}),
    };
    await transactionResult(tx, tx.objectStore("songs").put(next));
  }

  async clearSong(library: string, path: string): Promise<void> {
    const database = await this.databasePromise;
    const existing = await this.getSongRecord(database, library, path);
    const tx = database.transaction(["songs", "blobs"], "readwrite");
    for (const track of existing.tracks) {
      tx.objectStore("blobs").delete(blobKey(library, path, track.id));
    }
    await transactionResult(tx, tx.objectStore("songs").delete(existing.key));
  }

  async close(): Promise<void> {
    (await this.databasePromise).close();
  }

  private async getSongRecord(
    database: IDBDatabase,
    library: string,
    path: string,
  ): Promise<StoredSongMultitrack> {
    const key = songKey(library, path);
    const tx = database.transaction("songs", "readonly");
    const found = (await transactionResult(
      tx,
      tx.objectStore("songs").get(key),
    )) as StoredSongMultitrack | undefined;
    return (
      found ?? {
        key,
        library,
        path,
        tracks: [],
        markers: [],
        updatedAt: Date.now(),
      }
    );
  }
}
