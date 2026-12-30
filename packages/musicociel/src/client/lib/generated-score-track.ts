import type {
  MultitrackEngine,
  TrackConfig,
  TrackState,
} from "@musicociel/multitrack";
import type { AbcPlaybackTimeline } from "../../core/abc-playback.js";
import * as m from "./paraglide/messages.js";
import { scoreRenderingAbortError } from "./score-audio-errors.js";
import { renderScoreAudio } from "./score-audio-renderer.js";
import { prepareScorePlayback } from "./score-playback.js";

export const generatedScoreTrackId = "abc-score";

export function generatedScoreTrackConfig(
  existing?: TrackConfig | TrackState,
): TrackConfig {
  if (existing) {
    return {
      id: generatedScoreTrackId,
      name: existing.name,
      gain: existing.gain,
      pan: existing.pan,
      mute: existing.mute,
      solo: existing.solo,
      offset: existing.offset,
      generated: "abc-score",
    };
  }
  return {
    id: generatedScoreTrackId,
    name: m.score(),
    gain: 1,
    pan: 0,
    mute: false,
    solo: false,
    offset: 0,
    generated: "abc-score",
  };
}

export async function installGeneratedScoreTrack(
  engine: MultitrackEngine,
  abcSource: string,
  audioTransposition: number,
  signal?: AbortSignal,
  baseConfig?: TrackConfig,
): Promise<AbcPlaybackTimeline> {
  const existing = engine
    .getState()
    .tracks.find((track) => track.id === generatedScoreTrackId);
  let prepared: Awaited<ReturnType<typeof prepareScorePlayback>> | undefined;
  const audio = (async () => {
    prepared = await prepareScorePlayback(abcSource, audioTransposition);
    if (signal?.aborted) throw scoreRenderingAbortError();
    return renderScoreAudio(prepared.midiParts, {
      ...(signal ? { signal } : {}),
    });
  })();
  const loaded = await engine.loadGeneratedTrack(
    generatedScoreTrackConfig(existing ?? baseConfig),
    audio,
  );
  if (loaded.error) {
    if (signal?.aborted) throw scoreRenderingAbortError();
    throw new Error(loaded.error);
  }
  if (!prepared) throw new Error("Could not prepare score playback");
  return prepared.timeline;
}

export function removeGeneratedScoreTrack(engine: MultitrackEngine): void {
  if (
    engine.getState().tracks.some((track) => track.id === generatedScoreTrackId)
  ) {
    engine.removeTrack(generatedScoreTrackId);
  }
}
