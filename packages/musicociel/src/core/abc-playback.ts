export interface AbcFlattenedEvent {
  cmd: string;
  pitch?: number;
  volume?: number;
  start?: number;
  duration?: number;
  instrument?: number;
  startChar?: number;
  endChar?: number;
  channel?: number;
  type?: string;
  text?: string;
  gap?: number;
  cents?: number;
}

export interface AbcFlattenedAudio {
  tracks: AbcFlattenedEvent[][];
  tempo: number;
  totalDuration: number;
}

export interface AbcTuneTiming {
  getMeterFraction(): { num?: number; den?: number };
  millisecondsPerMeasure(tempo?: number): number;
}

export interface AbcPlaybackNote {
  start: number;
  duration: number;
  pitch: number;
  volume: number;
  instrument: number;
  startChar: number;
  endChar: number;
  tuneIndex: number;
  voiceIndex: number;
}

export interface AbcPlaybackTune {
  start: number;
  duration: number;
}

export interface AbcPlaybackTimeline {
  duration: number;
  notes: AbcPlaybackNote[];
  tunes: AbcPlaybackTune[];
}

export interface AbcPlaybackPosition {
  tuneIndex: number;
  startChar: number;
  endChar: number;
  voiceIndex?: number;
}

export function abcSecondsPerWholeNote(
  tune: AbcTuneTiming,
  flattened: AbcFlattenedAudio,
): number {
  const meter = tune.getMeterFraction();
  const meterSize =
    meter.den && meter.den > 0 && meter.num !== undefined
      ? meter.num / meter.den
      : 1;
  const milliseconds = tune.millisecondsPerMeasure(flattened.tempo);
  if (
    !Number.isFinite(milliseconds) ||
    milliseconds <= 0 ||
    !Number.isFinite(meterSize) ||
    meterSize <= 0
  ) {
    return 2;
  }
  return milliseconds / 1000 / meterSize;
}

export function abcFlattenedTuneDuration(
  tune: AbcTuneTiming,
  flattened: AbcFlattenedAudio,
): number {
  return flattened.totalDuration * abcSecondsPerWholeNote(tune, flattened);
}

export function abcFlattenedAudioForPasses(
  flattened: AbcFlattenedAudio,
  passes: number,
): AbcFlattenedAudio {
  if (!Number.isInteger(passes) || passes < 1 || passes === 2) return flattened;
  const baseDuration = flattened.totalDuration / 2;
  if (!Number.isFinite(baseDuration) || baseDuration <= 0) return flattened;
  const epsilon = baseDuration / 1_000_000;
  const tracks = flattened.tracks.map((track) => {
    const firstPass = track.filter(
      (event) =>
        typeof event.start !== "number" || event.start < baseDuration - epsilon,
    );
    const repeated: AbcFlattenedEvent[] = [];
    for (let pass = 0; pass < passes; pass += 1) {
      for (const event of firstPass) {
        if (typeof event.start !== "number") {
          if (pass === 0) repeated.push({ ...event });
          continue;
        }
        repeated.push({
          ...event,
          start: event.start + pass * baseDuration,
        });
      }
    }
    return repeated;
  });
  return {
    ...flattened,
    tracks,
    totalDuration: baseDuration * passes,
  };
}

export function abcPlaybackTimelineFromFlattenedTunes(
  items: readonly {
    tune: AbcTuneTiming;
    flattened: AbcFlattenedAudio;
    sourceOffset?: number;
  }[],
): AbcPlaybackTimeline {
  const notes: AbcPlaybackNote[] = [];
  const tunes: AbcPlaybackTune[] = [];
  let timeOffset = 0;

  for (const [tuneIndex, item] of items.entries()) {
    const sourceOffset = item.sourceOffset ?? 0;
    const secondsPerWhole = abcSecondsPerWholeNote(item.tune, item.flattened);
    const duration = item.flattened.totalDuration * secondsPerWhole;
    tunes.push({ start: timeOffset, duration });
    for (const [voiceIndex, track] of item.flattened.tracks.entries()) {
      for (const event of track) {
        if (
          event.cmd !== "note" ||
          !Number.isFinite(event.pitch) ||
          !Number.isFinite(event.start) ||
          !Number.isFinite(event.duration) ||
          !Number.isInteger(event.startChar) ||
          !Number.isInteger(event.endChar)
        ) {
          continue;
        }
        notes.push({
          start: timeOffset + event.start! * secondsPerWhole,
          duration: event.duration! * secondsPerWhole,
          pitch: event.pitch!,
          volume: event.volume ?? 100,
          instrument: event.instrument ?? 0,
          startChar: event.startChar! - sourceOffset,
          endChar: event.endChar! - sourceOffset,
          tuneIndex,
          voiceIndex,
        });
      }
    }
    timeOffset += duration;
  }

  notes.sort((left, right) =>
    left.start !== right.start
      ? left.start - right.start
      : left.startChar - right.startChar,
  );
  return { duration: timeOffset, notes, tunes };
}

export function abcPlaybackPositionAt(
  timeline: AbcPlaybackTimeline,
  time: number,
): AbcPlaybackPosition | undefined {
  if (!timeline.notes.length || !Number.isFinite(time)) return undefined;
  if (time > timeline.duration + 0.0005) return undefined;
  if (time < timeline.notes[0]!.start) {
    const first = timeline.notes[0]!;
    return {
      tuneIndex: first.tuneIndex,
      startChar: first.startChar,
      endChar: first.endChar,
    };
  }
  let low = 0;
  let high = timeline.notes.length - 1;
  let best = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (timeline.notes[middle]!.start <= time + 0.0005) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  const note = timeline.notes[best]!;
  return {
    tuneIndex: note.tuneIndex,
    startChar: note.startChar,
    endChar: note.endChar,
  };
}

export function abcPlaybackTimeAtPosition(
  timeline: AbcPlaybackTimeline,
  position: { tuneIndex: number; startChar: number },
): number | undefined {
  if (
    !Number.isInteger(position.tuneIndex) ||
    position.tuneIndex < 0 ||
    !Number.isInteger(position.startChar) ||
    position.startChar < 0
  )
    return undefined;
  let best: number | undefined;
  for (const note of timeline.notes) {
    if (note.tuneIndex !== position.tuneIndex) continue;
    if (note.startChar < position.startChar) continue;
    if (best === undefined || note.start < best) best = note.start;
  }
  return best;
}

export function abcPlaybackPositionsAt(
  timeline: AbcPlaybackTimeline,
  time: number,
): AbcPlaybackPosition[] {
  if (!Number.isFinite(time) || time < 0 || time > timeline.duration + 0.0005)
    return [];
  const positions = new Map<number, AbcPlaybackPosition>();
  for (const note of timeline.notes) {
    if (note.start > time + 0.0005) break;
    if (time >= note.start + note.duration - 0.0005) continue;
    positions.set(note.voiceIndex, {
      tuneIndex: note.tuneIndex,
      startChar: note.startChar,
      endChar: note.endChar,
      voiceIndex: note.voiceIndex,
    });
  }
  return [...positions.values()];
}
