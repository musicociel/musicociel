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

export interface MultitrackState {
  playing: boolean;
  recording: boolean;
  countingIn: boolean;
  countInBeat: number;
  previewing: boolean;
  currentTime: number;
  duration: number;
  loop: LoopRange | null;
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
