import type {
  MultitrackEngine,
  TrackConfig,
  TrackState,
} from "@musicociel/multitrack";
import type { AbcPlaybackTimeline } from "../../core/abc-playback.js";
import * as m from "./paraglide/messages.js";
import { scoreRenderingAbortError } from "./score-audio-errors.js";
import { renderScoreAudio } from "./score-audio-renderer.js";
import {
  prepareScorePlayback,
  type PreparedScorePlayback,
  type ScorePlaybackVoice,
} from "./score-playback.js";

export function generatedScoreTrackId(voiceIndex: number): string {
  return `abc-score-voice-${voiceIndex + 1}`;
}

export function generatedScoreTrackConfig(
  voice: ScorePlaybackVoice,
  existing?: TrackConfig | TrackState,
): TrackConfig {
  return {
    id: generatedScoreTrackId(voice.index),
    name:
      existing?.name ??
      (voice.index === 0 && voice.name === "Voice 1" ? m.score() : voice.name),
    gain: existing?.gain ?? 1,
    pan: existing?.pan ?? 0,
    mute: existing?.mute ?? false,
    solo: existing?.solo ?? false,
    offset: 0,
    generated: "abc-score",
  };
}

function removeGeneratedTracksExcept(
  engine: MultitrackEngine,
  keptIds: ReadonlySet<string>,
): void {
  for (const track of engine.getState().tracks) {
    if (track.generated === "abc-score" && !keptIds.has(track.id)) {
      engine.removeTrack(track.id);
    }
  }
}

async function installGeneratedScoreError(
  engine: MultitrackEngine,
  cause: unknown,
): Promise<void> {
  const id = generatedScoreTrackId(0);
  removeGeneratedTracksExcept(engine, new Set([id]));
  const error = cause instanceof Error ? cause : new Error(String(cause));
  await engine.loadGeneratedTrack(
    {
      id,
      name: m.score(),
      gain: 1,
      pan: 0,
      mute: false,
      solo: false,
      offset: 0,
      generated: "abc-score",
    },
    Promise.reject(error),
  );
}

async function renderVoiceParts(
  prepared: PreparedScorePlayback,
  voice: ScorePlaybackVoice,
  signal?: AbortSignal,
) {
  const parts = prepared.midiParts.filter(
    (part) => part.voiceIndex === voice.index,
  );
  if (!parts.length) throw new Error("ABC score has no playable notes");
  if (signal?.aborted) throw scoreRenderingAbortError();
  return renderScoreAudio(parts, {
    ...(signal ? { signal } : {}),
  });
}

export async function installGeneratedScoreTrack(
  engine: MultitrackEngine,
  abcSource: string,
  audioTransposition: number,
  signal?: AbortSignal,
  baseConfigs: readonly TrackConfig[] = [],
): Promise<AbcPlaybackTimeline> {
  let prepared: PreparedScorePlayback;
  try {
    prepared = await prepareScorePlayback(abcSource, audioTransposition);
  } catch (cause) {
    await installGeneratedScoreError(engine, cause);
    throw cause;
  }
  if (signal?.aborted) throw scoreRenderingAbortError();

  const existingTracks = engine.getState().tracks;
  const keptIds = new Set(
    prepared.voices.map((voice) => generatedScoreTrackId(voice.index)),
  );
  removeGeneratedTracksExcept(engine, keptIds);
  const renderedVoices = await Promise.all(
    prepared.voices.map(async (voice) => {
      const id = generatedScoreTrackId(voice.index);
      const existing =
        existingTracks.find((track) => track.id === id) ??
        baseConfigs.find((track) => track.id === id);
      return {
        config: generatedScoreTrackConfig(voice, existing),
        audio: await renderVoiceParts(prepared, voice, signal),
      };
    }),
  );
  if (signal?.aborted) throw scoreRenderingAbortError();
  const loaded = await Promise.all(
    renderedVoices.map((voice) =>
      engine.loadGeneratedTrack(voice.config, voice.audio),
    ),
  );
  const failed = loaded.find((track) => track.error);
  if (failed?.error) {
    if (signal?.aborted) throw scoreRenderingAbortError();
    throw new Error(failed.error);
  }
  return prepared.timeline;
}

export function removeGeneratedScoreTrack(engine: MultitrackEngine): void {
  removeGeneratedTracksExcept(engine, new Set());
}
