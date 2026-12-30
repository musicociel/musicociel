import {
  createArrangement,
  defaultArrangementPathForSong,
  defaultAudioPathForTrack,
  parseArrangement,
  relativeReference,
  resolveReference,
  updateArrangement,
  type ArrangementTrack,
} from "@musicociel/format";
import { LfsBlobCache } from "@musicociel/git-lfs/client";
import {
  clampGain,
  clampOffset,
  clampPan,
  sortMarkers,
  type SectionMarker,
  type TrackConfig,
} from "@musicociel/multitrack";
import { libraryBaseUrl, libraryFileUrl, loadUiConfig } from "./api.js";
import { isLocalLibraryId } from "./local-repositories.js";
import { repositories } from "./repositories.js";

export interface SharedTrackMeta {
  config: TrackConfig;
  repoPath: string;
  oid?: string;
  size?: number;
}

export interface LoadedSharedArrangement {
  arrangementPath: string;
  rawText: string;
  baseCommit: string;
  tracks: SharedTrackMeta[];
  generatedTracks: TrackConfig[];
  markers: SectionMarker[];
}

export interface UploadProgress {
  trackIndex: number;
  trackCount: number;
  loadedBytes: number;
  totalBytes: number;
}

interface PublicationFileEntry {
  path: string;
  sha256: string;
  size: number;
  lfs?: boolean;
}

interface PublicationManifest {
  version: string;
  files: PublicationFileEntry[];
}

export function extensionForTrackBlob(blob: Blob, fileName?: string): string {
  if (fileName) {
    const match = /\.([a-zA-Z0-9]{1,8})$/.exec(fileName.trim());
    if (match?.[1]) return match[1].toLowerCase();
  }
  const type = blob.type.toLowerCase();
  if (type.includes("opus") || type.includes("ogg")) return "opus";
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  if (type.includes("wav")) return "wav";
  if (type.includes("flac")) return "flac";
  if (type.includes("mp4") || type.includes("m4a")) return "m4a";
  if (type.includes("aac")) return "aac";
  if (type.includes("webm")) return "webm";
  return "opus";
}

function directoryOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash) : "";
}

export async function loadSharedArrangement(
  library: string,
  songPath: string,
  fetcher: typeof fetch = fetch,
): Promise<LoadedSharedArrangement | null> {
  const filesByPath = new Map<string, { sha256?: string; size: number }>();
  let manifestVersion = "";
  let allPaths: string[] = [];
  let readText: (path: string) => Promise<string | undefined>;

  if (isLocalLibraryId(library)) {
    const backend = await repositories.get(library);
    if (!backend) return null;
    const entries = await backend.list();
    for (const entry of entries) {
      filesByPath.set(entry.path, { size: entry.size ?? 0 });
    }
    allPaths = entries.map((entry) => entry.path);
    readText = async (path) => {
      try {
        return await backend.readText(path);
      } catch {
        return undefined;
      }
    };
  } else {
    await loadUiConfig().catch(() => undefined);
    const pubUrl = `${libraryBaseUrl(library)}/publication.json`;
    const pubRes = await fetcher(pubUrl, {
      cache: "no-store",
      headers: {},
    });
    if (!pubRes.ok) return null;
    const manifest = (await pubRes.json()) as PublicationManifest;
    if (!manifest || !Array.isArray(manifest.files)) return null;
    manifestVersion = manifest.version;
    for (const file of manifest.files) {
      filesByPath.set(file.path, { sha256: file.sha256, size: file.size });
    }
    allPaths = manifest.files.map((file) => file.path);
    readText = async (path) => {
      const res = await fetcher(libraryFileUrl(library, path), {
        cache: "no-store",
        headers: {},
      });
      return res.ok ? await res.text() : undefined;
    };
  }

  const defaultPath = defaultArrangementPathForSong(songPath);
  const candidates: string[] = [];
  if (filesByPath.has(defaultPath)) {
    candidates.push(defaultPath);
  }
  const songDir = directoryOf(songPath);
  for (const path of allPaths) {
    if (
      path !== defaultPath &&
      path.toLowerCase().endsWith(".musicociel") &&
      directoryOf(path) === songDir
    ) {
      candidates.push(path);
    }
  }

  for (const candidatePath of candidates) {
    const rawText = await readText(candidatePath);
    if (rawText === undefined) continue;
    let arrangement;
    try {
      arrangement = parseArrangement(rawText);
    } catch {
      continue;
    }
    if (arrangement.leadsheet) {
      try {
        const resolved = resolveReference(candidatePath, arrangement.leadsheet);
        if (resolved !== songPath) continue;
      } catch {
        continue;
      }
    } else if (candidatePath !== defaultPath) {
      continue;
    }

    const tracks: SharedTrackMeta[] = [];
    const generatedTracks: TrackConfig[] = [];
    for (const track of arrangement.tracks ?? []) {
      if (track.type === "abc-score") {
        generatedTracks.push({
          id: track.id,
          name: track.name,
          gain: clampGain(track.gain ?? 1),
          pan: clampPan(track.pan ?? 0),
          mute: track.mute === true,
          solo: track.solo === true,
          offset: clampOffset(track.offset ?? 0),
          generated: "abc-score",
        });
        continue;
      }
      if (typeof track.file !== "string") continue;
      let repoPath: string;
      try {
        repoPath = resolveReference(candidatePath, track.file);
      } catch {
        continue;
      }
      const fileEntry = filesByPath.get(repoPath);
      const clips = track.clips?.map((clip) => ({
        id: clip.id,
        start: clampOffset(clip.start),
        trimStart: Math.max(0, clip.trimStart),
        duration: clip.duration,
      }));
      tracks.push({
        config: {
          id: track.id,
          name: track.name,
          gain: clampGain(track.gain ?? 1),
          pan: clampPan(track.pan ?? 0),
          mute: track.mute === true,
          solo: track.solo === true,
          offset:
            clips && clips.length > 0
              ? clampOffset(clips[0]!.start)
              : clampOffset(track.offset ?? 0),
          ...(clips && clips.length > 0 ? { clips } : {}),
        },
        repoPath,
        ...(fileEntry
          ? {
              ...(fileEntry.sha256 ? { oid: fileEntry.sha256 } : {}),
              size: fileEntry.size,
            }
          : {}),
      });
    }

    const markers: SectionMarker[] = sortMarkers(
      (arrangement.markers ?? []).map((marker) => ({
        time: marker.time,
        position: { section: marker.position.section },
      })),
    );

    return {
      arrangementPath: candidatePath,
      rawText,
      baseCommit: manifestVersion,
      tracks,
      generatedTracks,
      markers,
    };
  }

  return null;
}

export async function fetchSharedTrackBlob(
  library: string,
  repoPath: string,
  oid?: string,
  cache?: LfsBlobCache,
  fetcher: typeof fetch = fetch,
): Promise<Blob> {
  if (isLocalLibraryId(library)) {
    const backend = await repositories.get(library);
    if (!backend) {
      throw new Error(`Could not load audio track: library not found`);
    }
    const bytes = await backend.read(repoPath);
    return new Blob([new Uint8Array(bytes)]);
  }
  if (oid && cache) {
    try {
      const cached = await cache.get(oid);
      if (cached) return cached;
    } catch {
      // Cache read failure should not prevent online playback
    }
  }
  const response = await fetcher(libraryFileUrl(library, repoPath), {
    cache: "no-store",
    headers: {},
  });
  if (!response.ok) {
    throw new Error(`Could not load audio track: HTTP ${response.status}`);
  }
  const blob = await response.blob();
  if (oid && cache) {
    void cache.put(oid, blob).catch(() => undefined);
  }
  return blob;
}

export async function uploadLfsBlob(
  library: string,
  blob: Blob,
  onProgress?: (loaded: number, total: number) => void,
  fetcher: typeof fetch = fetch,
): Promise<{ oid: string; size: number }> {
  const url = `/api/libraries/${encodeURIComponent(library)}/lfs`;
  if (typeof XMLHttpRequest !== "undefined" && fetcher === fetch) {
    return new Promise((resolveUpload, rejectUpload) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url);
      const headers = {
        "Content-Type": blob.type || "application/octet-stream",
      };
      for (const [key, value] of Object.entries(headers)) {
        xhr.setRequestHeader(key, value);
      }
      xhr.upload.onprogress = (event) => {
        if (onProgress) {
          onProgress(
            event.loaded,
            event.lengthComputable ? event.total : blob.size,
          );
        }
      };
      xhr.onload = () => {
        let data: { oid?: string; size?: number; error?: string } | undefined;
        try {
          data = JSON.parse(xhr.responseText) as {
            oid?: string;
            size?: number;
            error?: string;
          };
        } catch {
          data = undefined;
        }
        if (
          xhr.status >= 200 &&
          xhr.status < 300 &&
          data?.oid &&
          typeof data.size === "number"
        ) {
          resolveUpload({ oid: data.oid, size: data.size });
          return;
        }
        rejectUpload(
          new Error(
            data?.error === "too_large"
              ? "Audio file exceeds the server LFS size limit"
              : `Upload failed (HTTP ${xhr.status})`,
          ),
        );
      };
      xhr.onerror = () =>
        rejectUpload(new Error("Network error while uploading audio"));
      xhr.send(blob);
    });
  }

  const res = await fetcher(url, {
    method: "POST",
    headers: {
      "Content-Type": blob.type || "application/octet-stream",
    },
    body: blob,
  });
  const data = (await res.json().catch(() => ({}))) as {
    oid?: string;
    size?: number;
    error?: string;
  };
  if (!res.ok || !data.oid || typeof data.size !== "number") {
    throw new Error(
      data.error === "too_large"
        ? "Audio file exceeds the server LFS size limit"
        : `Upload failed (HTTP ${res.status})`,
    );
  }
  onProgress?.(blob.size, blob.size);
  return { oid: data.oid, size: data.size };
}

export interface SaveArrangementOptions {
  library: string;
  songPath: string;
  existing?: LoadedSharedArrangement | null;
  tracks: Array<{
    config: TrackConfig;
    blob: Blob;
    fileName?: string;
    existingRepoPath?: string;
    existingOid?: string;
    existingSize?: number;
  }>;
  generatedTracks?: TrackConfig[];
  markers: SectionMarker[];
  cache?: LfsBlobCache;
  onProgress?: (progress: UploadProgress) => void;
  fetcher?: typeof fetch;
}

export interface SaveArrangementResult {
  commit: string;
  arrangement: LoadedSharedArrangement;
}

function generatedArrangementTracks(
  configs: readonly TrackConfig[] | undefined,
): ArrangementTrack[] {
  return (configs ?? [])
    .filter((config) => config.generated === "abc-score")
    .map((config) => ({
      id: config.id,
      name: config.name,
      type: "abc-score" as const,
      ...(config.offset !== 0 ? { offset: clampOffset(config.offset) } : {}),
      ...(config.gain !== 1 ? { gain: clampGain(config.gain) } : {}),
      ...(config.pan !== 0 ? { pan: clampPan(config.pan) } : {}),
      ...(config.mute ? { mute: true } : {}),
      ...(config.solo ? { solo: true } : {}),
    }));
}

function generatedTrackConfigs(
  configs: readonly TrackConfig[] | undefined,
): TrackConfig[] {
  return (configs ?? [])
    .filter((config) => config.generated === "abc-score")
    .map((config) => ({
      id: config.id,
      name: config.name,
      gain: clampGain(config.gain),
      pan: clampPan(config.pan),
      mute: Boolean(config.mute),
      solo: Boolean(config.solo),
      offset: clampOffset(config.offset),
      generated: "abc-score" as const,
    }));
}

export async function saveArrangementToLibrary(
  options: SaveArrangementOptions,
): Promise<SaveArrangementResult> {
  const fetcher = options.fetcher ?? fetch;
  const arrangementPath =
    options.existing?.arrangementPath ??
    defaultArrangementPathForSong(options.songPath);

  if (isLocalLibraryId(options.library)) {
    const backend = await repositories.get(options.library);
    if (!backend || !backend.capabilities.write) {
      throw new Error("Library is not writable");
    }
    const writes: Array<{ path: string; content: Uint8Array | string }> = [];
    const arrangementTracks: ArrangementTrack[] = [];
    const nextSharedTracks: SharedTrackMeta[] = [];
    const keptRepoPaths = new Set<string>();
    const totalBytes = options.tracks.reduce(
      (sum, item) => sum + (item.existingRepoPath ? 0 : item.blob.size),
      0,
    );
    let completedBytes = 0;

    for (let index = 0; index < options.tracks.length; index += 1) {
      const item = options.tracks[index]!;
      let repoPath = item.existingRepoPath;
      const size = item.existingSize ?? item.blob.size;
      if (!repoPath) {
        const ext = extensionForTrackBlob(item.blob, item.fileName);
        repoPath = defaultAudioPathForTrack(
          options.songPath,
          item.config.id,
          ext,
        );
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        writes.push({ path: repoPath, content: bytes });
        completedBytes += item.blob.size;
        options.onProgress?.({
          trackIndex: index,
          trackCount: options.tracks.length,
          loadedBytes: completedBytes,
          totalBytes,
        });
      }
      keptRepoPaths.add(repoPath);
      const relFile = relativeReference(arrangementPath, repoPath);
      const hasCustomClips = Boolean(
        item.config.clips && item.config.clips.length > 0,
      );
      arrangementTracks.push({
        id: item.config.id,
        name: item.config.name,
        file: relFile,
        offset: item.config.offset,
        gain: item.config.gain,
        pan: item.config.pan,
        ...(item.config.mute ? { mute: true } : {}),
        ...(item.config.solo ? { solo: true } : {}),
        ...(hasCustomClips ? { clips: item.config.clips } : {}),
      });
      nextSharedTracks.push({
        config: item.config,
        repoPath,
        size,
      });
    }

    arrangementTracks.push(
      ...generatedArrangementTracks(options.generatedTracks),
    );
    const nextYaml = options.existing
      ? updateArrangement(options.existing.rawText, {
          tracks: arrangementTracks,
          markers: options.markers,
        })
      : createArrangement({
          leadsheet: relativeReference(arrangementPath, options.songPath),
          tracks: arrangementTracks,
          markers: options.markers,
        });
    writes.push({ path: arrangementPath, content: nextYaml });
    await backend.write(writes);
    if (backend.capabilities.delete) {
      for (const prev of options.existing?.tracks ?? []) {
        if (!keptRepoPaths.has(prev.repoPath)) {
          await backend.delete(prev.repoPath).catch(() => undefined);
        }
      }
    }
    return {
      commit: "",
      arrangement: {
        arrangementPath,
        rawText: nextYaml,
        baseCommit: "",
        tracks: nextSharedTracks,
        generatedTracks: generatedTrackConfigs(options.generatedTracks),
        markers: options.markers,
      },
    };
  }

  const commitFiles: Array<
    | { path: string; content: string | null }
    | { path: string; lfs: { oid: string; size: number } }
  > = [];
  const lfsPatterns = new Set<string>();
  const arrangementTracks: ArrangementTrack[] = [];
  const nextSharedTracks: SharedTrackMeta[] = [];
  const keptRepoPaths = new Set<string>();

  const toUpload = options.tracks.filter(
    (item) => !item.existingRepoPath || !item.existingOid,
  );
  const totalBytes = toUpload.reduce((sum, item) => sum + item.blob.size, 0);
  let completedBytes = 0;
  let uploadedCount = 0;

  for (const item of options.tracks) {
    let repoPath = item.existingRepoPath;
    let oid = item.existingOid;
    let size = item.existingSize;

    if (!repoPath || !oid || size === undefined) {
      const ext = extensionForTrackBlob(item.blob, item.fileName);
      repoPath = defaultAudioPathForTrack(
        options.songPath,
        item.config.id,
        ext,
      );
      lfsPatterns.add(`*.${ext}`);
      const trackIndex = uploadedCount;
      const uploaded = await uploadLfsBlob(
        options.library,
        item.blob,
        (loaded) => {
          options.onProgress?.({
            trackIndex,
            trackCount: toUpload.length,
            loadedBytes: completedBytes + loaded,
            totalBytes,
          });
        },
        fetcher,
      );
      completedBytes += item.blob.size;
      uploadedCount += 1;
      oid = uploaded.oid;
      size = uploaded.size;
      commitFiles.push({ path: repoPath, lfs: { oid, size } });
      if (options.cache) {
        void options.cache.put(oid, item.blob).catch(() => undefined);
      }
    }

    keptRepoPaths.add(repoPath);
    const relFile = relativeReference(arrangementPath, repoPath);
    const hasCustomClips = Boolean(
      item.config.clips && item.config.clips.length > 0,
    );
    arrangementTracks.push({
      id: item.config.id,
      name: item.config.name,
      file: relFile,
      offset: item.config.offset,
      gain: item.config.gain,
      pan: item.config.pan,
      ...(item.config.mute ? { mute: true } : {}),
      ...(item.config.solo ? { solo: true } : {}),
      ...(hasCustomClips ? { clips: item.config.clips } : {}),
    });
    nextSharedTracks.push({
      config: item.config,
      repoPath,
      oid,
      size,
    });
  }

  for (const prev of options.existing?.tracks ?? []) {
    if (!keptRepoPaths.has(prev.repoPath)) {
      commitFiles.push({ path: prev.repoPath, content: null });
    }
  }

  arrangementTracks.push(
    ...generatedArrangementTracks(options.generatedTracks),
  );
  const nextYaml = options.existing
    ? updateArrangement(options.existing.rawText, {
        tracks: arrangementTracks,
        markers: options.markers,
      })
    : createArrangement({
        leadsheet: relativeReference(arrangementPath, options.songPath),
        tracks: arrangementTracks,
        markers: options.markers,
      });

  commitFiles.push({ path: arrangementPath, content: nextYaml });

  const commitRes = await fetcher(
    `/api/libraries/${encodeURIComponent(options.library)}/commit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `Update audio tracks for ${options.songPath}`,
        ...(options.existing?.baseCommit
          ? { baseCommit: options.existing.baseCommit }
          : {}),
        files: commitFiles,
        ...(lfsPatterns.size > 0
          ? { ensureLfsAttributes: [...lfsPatterns] }
          : {}),
      }),
    },
  );
  const commitJson = (await commitRes.json().catch(() => ({}))) as {
    commit?: string;
    error?: string;
  };
  if (!commitRes.ok || !commitJson.commit) {
    throw new Error(
      commitJson.error === "conflict"
        ? "This arrangement was updated by someone else. Reload and try again."
        : `Save failed (HTTP ${commitRes.status})`,
    );
  }

  return {
    commit: commitJson.commit,
    arrangement: {
      arrangementPath,
      rawText: nextYaml,
      baseCommit: commitJson.commit,
      tracks: nextSharedTracks,
      generatedTracks: generatedTrackConfigs(options.generatedTracks),
      markers: options.markers,
    },
  };
}
