import {
  sectionRawContent,
  sections,
  type ChordProSong,
} from "@musicociel/chordpro";
import {
  abcFlattenedAudioForPasses,
  abcPlaybackTimelineFromFlattenedTunes,
  abcSecondsPerWholeNote,
  type AbcFlattenedAudio,
  type AbcPlaybackTimeline,
  type AbcTuneTiming,
} from "../../core/abc-playback.js";
import { abcTuneStartOffsets } from "../../core/abc-tunes.js";
import { prepareAbcForRender } from "./abc.js";
import { loadAbcjs } from "./abcjs-loader.js";

function correctAbcjsMidiTempo(
  midi: Uint8Array,
  secondsPerWholeNote: number,
): Uint8Array {
  if (!Number.isFinite(secondsPerWholeNote) || secondsPerWholeNote <= 0)
    return midi;
  // abcjs writes meter-beat tempo as quarter-note MIDI tempo outside */8 meters.
  const microsecondsPerQuarter = Math.round(secondsPerWholeNote * 250_000);
  const corrected = new Uint8Array(midi);
  for (let index = 0; index + 5 < corrected.length; index++) {
    if (
      corrected[index] !== 0xff ||
      corrected[index + 1] !== 0x51 ||
      corrected[index + 2] !== 0x03
    )
      continue;
    corrected[index + 3] = (microsecondsPerQuarter >> 16) & 0xff;
    corrected[index + 4] = (microsecondsPerQuarter >> 8) & 0xff;
    corrected[index + 5] = microsecondsPerQuarter & 0xff;
    return corrected;
  }
  return midi;
}

function abcRepeatPasses(source: string): number | undefined {
  const matches = [
    ...source.matchAll(/^%musicociel-repeat-passes\s+(\d+)\s*$/gmu),
  ];
  if (matches.length !== 1) return undefined;
  const passes = Number(matches[0]![1]);
  return Number.isInteger(passes) && passes >= 1 ? passes : undefined;
}

export interface PreparedScorePlayback {
  midiParts: Uint8Array[];
  timeline: AbcPlaybackTimeline;
}

export function abcScoreSourceFromSong(song: ChordProSong): string {
  return sections(song)
    .filter((section) => section.type === "abc")
    .map((section) => sectionRawContent(song, section).trim())
    .filter(Boolean)
    .join("\n\n");
}

export async function prepareScorePlayback(
  abcSource: string,
  audioTransposition: number,
): Promise<PreparedScorePlayback> {
  if (!abcSource.trim()) throw new Error("No ABC score is available");
  const abcjs = await loadAbcjs();
  const renderPreparedSource = prepareAbcForRender(abcSource).abc;
  const tunes = abcjs.parseOnly(renderPreparedSource);
  if (!tunes.length) throw new Error("No ABC tune is available");

  const tuneOffsets = abcTuneStartOffsets(renderPreparedSource);
  const midiParts: Uint8Array[] = [];
  const timingItems: Array<{
    tune: AbcTuneTiming;
    flattened: AbcFlattenedAudio;
    sourceOffset?: number;
  }> = [];
  const transpose = Number.isFinite(audioTransposition)
    ? Math.round(audioTransposition)
    : 0;

  const repeatPasses =
    tunes.length === 1 ? abcRepeatPasses(renderPreparedSource) : undefined;
  const midiTunes =
    repeatPasses !== undefined
      ? abcjs.parseOnly(renderPreparedSource.replaceAll(":|", "|"))
      : tunes;

  for (const [tuneIndex, tune] of tunes.entries()) {
    const audioOptions = {
      chordsOff: true,
      midiTranspose: transpose,
    };
    const flattened = tune.setUpAudio(audioOptions);
    const midiTune = midiTunes[tuneIndex] ?? tune;
    const midi = abcjs.synth.getMidiFile(midiTune, {
      ...audioOptions,
      midiOutputType: "binary",
    });
    if (!(midi instanceof Uint8Array)) {
      throw new Error("Could not generate score MIDI");
    }
    const correctedMidi = correctAbcjsMidiTempo(
      midi,
      abcSecondsPerWholeNote(tune, flattened),
    );
    const passCount = repeatPasses ?? 1;
    for (let pass = 0; pass < passCount; pass += 1)
      midiParts.push(correctedMidi);
    timingItems.push({
      tune,
      flattened: repeatPasses
        ? abcFlattenedAudioForPasses(flattened, repeatPasses)
        : flattened,
      sourceOffset: tuneOffsets[tuneIndex] ?? 0,
    });
  }

  const timeline = abcPlaybackTimelineFromFlattenedTunes(timingItems);
  if (!timeline.notes.length || timeline.duration <= 0) {
    throw new Error("ABC score has no playable notes");
  }

  return { midiParts, timeline };
}
