export interface TrackConfig {
  id: string;
  name: string;
  gain: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  offset: number;
}

export interface TrackState extends TrackConfig {
  duration: number;
  loaded: boolean;
  peaks: number[];
  error?: string;
}

export interface SectionMarker {
  time: number;
  position: {
    section: number;
  };
}

export interface LoopRange {
  start: number;
  end: number;
  enabled: boolean;
}

export interface RecordedTake {
  blob: Blob;
  mimeType: string;
  duration: number;
  suggestedOffset: number;
}

export type SpatialMode = "stereo" | "hrtf";

export interface HrtfPosition {
  x: number;
  y: number;
  z: number;
}

export interface MultitrackState {
  playing: boolean;
  recording: boolean;
  countingIn: boolean;
  countInBeat: number;
  previewing: boolean;
  currentTime: number;
  duration: number;
  loop: LoopRange | null;
  spatialMode: SpatialMode;
  activeSection: number | undefined;
  inputLevel: number;
  tracks: TrackState[];
  markers: SectionMarker[];
}

export interface TrackSchedule {
  delay: number;
  bufferOffset: number;
  duration: number;
}

const MIN_GAIN = 0;
const MAX_GAIN = 2;
const MIN_LOOP_LENGTH = 0.05;
const PREFERRED_RECORDING_MIMES = [
  "audio/webm;codecs=opus",
  "audio/ogg;codecs=opus",
  "audio/webm",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
] as const;

export function clampGain(gain: number): number {
  if (!Number.isFinite(gain)) return 1;
  return Math.max(MIN_GAIN, Math.min(MAX_GAIN, gain));
}

export function clampPan(pan: number): number {
  if (!Number.isFinite(pan)) return 0;
  return Math.max(-1, Math.min(1, pan));
}

export function panToHrtfPosition(pan: number, radius = 1.6): HrtfPosition {
  const clamped = clampPan(pan);
  const angle = clamped * (Math.PI / 2);
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 1.6;
  return {
    x: Math.round(Math.sin(angle) * safeRadius * 1000) / 1000,
    y: 0,
    z: Math.round(-Math.cos(angle) * safeRadius * 1000) / 1000,
  };
}

export function clampOffset(offset: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.round(offset * 1000) / 1000;
}

export function effectiveTrackGains(
  tracks: readonly Pick<TrackConfig, "id" | "gain" | "mute" | "solo">[],
): Map<string, number> {
  const hasSolo = tracks.some((track) => track.solo);
  const gains = new Map<string, number>();
  for (const track of tracks) {
    const audible = hasSolo ? track.solo && !track.mute : !track.mute;
    gains.set(track.id, audible ? clampGain(track.gain) : 0);
  }
  return gains;
}

export function computeTrackSchedule(
  playhead: number,
  trackOffset: number,
  bufferDuration: number,
): TrackSchedule | null {
  if (
    !Number.isFinite(playhead) ||
    !Number.isFinite(trackOffset) ||
    !Number.isFinite(bufferDuration) ||
    bufferDuration <= 0
  ) {
    return null;
  }
  const safePlayhead = Math.max(0, playhead);
  const trackEnd = trackOffset + bufferDuration;
  if (safePlayhead >= trackEnd) return null;
  if (safePlayhead < trackOffset) {
    return {
      delay: trackOffset - safePlayhead,
      bufferOffset: 0,
      duration: bufferDuration,
    };
  }
  const bufferOffset = safePlayhead - trackOffset;
  const remaining = bufferDuration - bufferOffset;
  if (remaining <= 0) return null;
  return {
    delay: 0,
    bufferOffset,
    duration: remaining,
  };
}

export function computeTotalDuration(
  tracks: readonly Pick<TrackState, "offset" | "duration">[],
): number {
  let max = 0;
  for (const track of tracks) {
    if (!Number.isFinite(track.duration) || track.duration <= 0) continue;
    const end = track.offset + track.duration;
    if (end > max) max = end;
  }
  return max;
}

export function sortMarkers(
  markers: readonly SectionMarker[],
): SectionMarker[] {
  return [...markers]
    .filter(
      (marker) =>
        Number.isFinite(marker.time) &&
        marker.time >= 0 &&
        Number.isInteger(marker.position.section) &&
        marker.position.section >= 0,
    )
    .sort((a, b) =>
      a.time !== b.time
        ? a.time - b.time
        : a.position.section - b.position.section,
    );
}

export function upsertSectionMarker(
  markers: readonly SectionMarker[],
  section: number,
  time: number,
): SectionMarker[] {
  const safeTime = Math.max(0, Math.round(time * 100) / 100);
  const filtered = markers.filter(
    (marker) => marker.position.section !== section,
  );
  return sortMarkers([...filtered, { time: safeTime, position: { section } }]);
}

export function removeSectionMarker(
  markers: readonly SectionMarker[],
  section: number,
): SectionMarker[] {
  return markers.filter((marker) => marker.position.section !== section);
}

export function activeMarkerSection(
  markers: readonly SectionMarker[],
  time: number,
): number | undefined {
  if (!markers.length || !Number.isFinite(time) || time < 0) return undefined;
  let active: number | undefined;
  for (const marker of sortMarkers(markers)) {
    if (marker.time <= time + 0.001) {
      active = marker.position.section;
    } else {
      break;
    }
  }
  return active;
}

export function markerTimeForSection(
  markers: readonly SectionMarker[],
  section: number,
): number | undefined {
  return sortMarkers(markers).find(
    (marker) => marker.position.section === section,
  )?.time;
}

export function computeLoopWrap(
  currentTime: number,
  loop: LoopRange | null,
): number | null {
  if (!loop || !loop.enabled) return null;
  if (
    !Number.isFinite(loop.start) ||
    !Number.isFinite(loop.end) ||
    loop.end <= loop.start + MIN_LOOP_LENGTH
  ) {
    return null;
  }
  if (currentTime >= loop.end) return Math.max(0, loop.start);
  return null;
}

export function selectRecordingMimeType(
  isTypeSupported: (mimeType: string) => boolean,
): string {
  for (const candidate of PREFERRED_RECORDING_MIMES) {
    if (isTypeSupported(candidate)) return candidate;
  }
  return "";
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const rounded = Math.floor(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatTimePrecise(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
  const tenths = Math.floor(seconds * 10);
  const mins = Math.floor(tenths / 600);
  const secs = Math.floor((tenths % 600) / 10);
  const frac = tenths % 10;
  return `${mins}:${secs.toString().padStart(2, "0")}.${frac}`;
}

const RULER_STEPS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120] as const;

export function computeRulerStep(
  pxPerSec: number,
  minMajorPx = 72,
): { major: number; minor: number } {
  const safePx = Number.isFinite(pxPerSec) && pxPerSec > 0 ? pxPerSec : 40;
  for (const step of RULER_STEPS) {
    if (step * safePx >= minMajorPx) {
      const minor = step >= 10 ? step / 5 : step >= 2 ? step / 2 : step / 4;
      return { major: step, minor };
    }
  }
  return { major: 120, minor: 30 };
}

export function computeWaveformPeaks(
  channels: readonly ArrayLike<number>[],
  bucketCount = 320,
): number[] {
  const count = Math.max(1, Math.min(2000, Math.floor(bucketCount)));
  const length = channels[0]?.length ?? 0;
  if (channels.length === 0 || length === 0) return [];
  const samplesPerBucket = length / count;
  const raw = new Array<number>(count);
  let maxPeak = 0;

  for (let bucket = 0; bucket < count; bucket += 1) {
    const start = Math.floor(bucket * samplesPerBucket);
    const end = Math.max(
      start + 1,
      Math.floor((bucket + 1) * samplesPerBucket),
    );
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let peak = 0;
    for (let ch = 0; ch < channels.length; ch += 1) {
      const data = channels[ch];
      if (!data) continue;
      for (let i = start; i < end && i < data.length; i += stride) {
        const value = Math.abs(data[i] ?? 0);
        if (value > peak) peak = value;
      }
    }
    raw[bucket] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  if (maxPeak < 1e-4) return raw.fill(0);
  const scale = 1 / maxPeak;
  for (let i = 0; i < count; i += 1) {
    raw[i] = Math.round(raw[i]! * scale * 1000) / 1000;
  }
  return raw;
}

export function normalizeTrackName(name: string, fallback: string): string {
  const trimmed = name.trim();
  return trimmed || fallback;
}

export function newTrackId(): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(36).padStart(2, "0"))
    .join("")
    .slice(0, 10);
}
