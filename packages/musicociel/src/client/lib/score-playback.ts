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

interface AbcjsMidiRenderer {
  setGlobalInfo(
    bpm: number,
    name: string | undefined,
    key: unknown,
    time: unknown,
  ): void;
  startTrack(): void;
  endTrack(): void;
  setText(type: string, text: string): void;
  setInstrument(instrument: number): void;
  setChannel(channel: number, pan?: number): void;
  startNote(pitch: number, loudness: number, cents?: number): void;
  endNote(pitch: number): void;
  addRest(length: number): void;
  getData(): string;
}

interface MidiNotePlacement {
  pitch: number;
  volume: number;
  cents?: number;
}

function addMidiNotes(
  midi: AbcjsMidiRenderer,
  notePlacement: Record<number, MidiNotePlacement[]>,
): void {
  const baseDuration = 480 * 4;
  const times = Object.keys(notePlacement)
    .map((time) => Number.parseFloat(time))
    .sort((left, right) => left - right);
  let lastTime = 0;
  for (const time of times) {
    if (time > lastTime) {
      midi.addRest((time - lastTime) * baseDuration);
      lastTime = time;
    }
    for (const event of notePlacement[time] ?? []) {
      if (event.volume) midi.startNote(event.pitch, event.volume, event.cents);
      else midi.endNote(event.pitch);
    }
  }
}

function midiDataUriToBytes(data: string): Uint8Array {
  const content = data.startsWith("data:audio/midi,")
    ? data.slice("data:audio/midi,".length)
    : data;
  const bytes: number[] = [];
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === "%") {
      bytes.push(Number.parseInt(content.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(content.charCodeAt(index));
    }
  }
  return new Uint8Array(bytes);
}

interface AbcjsTuneForMidi extends AbcTuneTiming {
  metaText?: { title?: string };
  getKeySignature(): unknown;
}

function midiForFlattenedTrack(
  abcjs: Awaited<ReturnType<typeof loadAbcjs>>,
  tune: AbcjsTuneForMidi,
  flattened: AbcFlattenedAudio,
  trackIndex: number,
  secondsPerWholeNote: number,
): Uint8Array {
  const midi = abcjs.synth.midiRenderer() as AbcjsMidiRenderer;
  const title = tune.metaText?.title;
  const key = tune.getKeySignature();
  const time = tune.getMeterFraction();
  let tempo = flattened.tempo;
  let beatsPerSecond = tempo / 60;
  if (
    time.den === 8 &&
    time.num !== undefined &&
    time.num !== 5 &&
    time.num !== 7
  ) {
    const millisecondsPerMeasure = tune.millisecondsPerMeasure();
    tempo = 60_000 / (millisecondsPerMeasure / time.num) / 2;
    beatsPerSecond = tempo / 60;
  }
  midi.setGlobalInfo(tempo, title, key, time);
  midi.startTrack();
  const notePlacement: Record<number, MidiNotePlacement[]> = {};
  const track = flattened.tracks[trackIndex] ?? [];
  for (const event of track) {
    switch (event.cmd) {
      case "text":
        if (event.type && event.text) midi.setText(event.type, event.text);
        break;
      case "program": {
        const channel = event.channel ?? trackIndex;
        if (event.instrument === 128) {
          midi.setChannel(9);
          midi.setInstrument(0);
        } else {
          midi.setChannel(channel);
          midi.setInstrument(event.instrument ?? 0);
        }
        break;
      }
      case "note": {
        if (
          !Number.isFinite(event.pitch) ||
          !Number.isFinite(event.start) ||
          !Number.isFinite(event.duration)
        )
          break;
        const start = event.start!;
        const end = start + event.duration! - (event.gap ?? 0) * beatsPerSecond;
        (notePlacement[start] ??= []).push({
          pitch: event.pitch!,
          volume: event.volume ?? 100,
          ...(event.cents !== undefined ? { cents: event.cents } : {}),
        });
        (notePlacement[end] ??= []).push({
          pitch: event.pitch!,
          volume: 0,
        });
        break;
      }
      default:
        break;
    }
  }
  addMidiNotes(midi, notePlacement);
  const lastEventTime = Math.max(
    0,
    ...Object.keys(notePlacement).map((time) => Number.parseFloat(time)),
  );
  if (flattened.totalDuration > lastEventTime + 0.000001) {
    midi.addRest((flattened.totalDuration - lastEventTime) * 480 * 4);
    // Keep the MIDI end-of-track at the notated end even when the voice ends
    // with rests. The simultaneous note-on/note-off has zero duration and is
    // inaudible, but keeps the MIDI duration visible to parsers.
    midi.startNote(48, 1);
    midi.endNote(48);
  }
  midi.endTrack();
  return correctAbcjsMidiTempo(
    midiDataUriToBytes(midi.getData()),
    secondsPerWholeNote,
  );
}

interface AbcjsTuneForVoices {
  lines?: {
    staff?: {
      title?: string[];
    }[];
  }[];
}

function abcEmbeddedVoiceNames(source: string): Map<number, string> {
  const names = new Map<number, string>();
  for (const match of source.matchAll(
    /^%musicociel-voice-name\s+(\{.*\})\s*$/gmu,
  )) {
    try {
      const metadata = JSON.parse(match[1]!) as {
        index?: unknown;
        name?: unknown;
      };
      if (
        Number.isInteger(metadata.index) &&
        (metadata.index as number) >= 0 &&
        typeof metadata.name === "string" &&
        metadata.name.trim()
      )
        names.set(metadata.index as number, metadata.name.trim());
    } catch {
      // Ignore malformed conversion metadata rather than rejecting playback.
    }
  }
  return names;
}

function abcVoiceNames(
  tune: AbcjsTuneForVoices,
  count: number,
  source: string,
): string[] {
  const titles: string[] = [];
  const seen: Record<string, true> = {};
  for (const line of tune.lines ?? []) {
    for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
      const voiceCount = staff.title?.length ?? 0;
      for (let voiceIndex = 0; voiceIndex < voiceCount; voiceIndex += 1) {
        const key = `${staffIndex}:${voiceIndex}`;
        if (seen[key]) continue;
        seen[key] = true;
        titles.push(staff.title?.[voiceIndex]?.trim() ?? "");
      }
    }
  }
  const embedded = abcEmbeddedVoiceNames(source);
  const used = new Set<string>();
  return Array.from({ length: count }, (_, index) => {
    const base = titles[index] || embedded.get(index) || `Voice ${index + 1}`;
    let name = base;
    if (used.has(name)) name = `${base} ${index + 1}`;
    used.add(name);
    return name;
  });
}

export interface ScorePlaybackVoice {
  index: number;
  id: string;
  name: string;
}

export interface ScorePlaybackMidiPart {
  midi: Uint8Array;
  voiceIndex: number;
  tuneIndex: number;
  offsetSeconds: number;
}

export interface PreparedScorePlayback {
  midiParts: ScorePlaybackMidiPart[];
  timeline: AbcPlaybackTimeline;
  voices: ScorePlaybackVoice[];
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
  const timingItems: Array<{
    tune: AbcTuneTiming;
    flattened: AbcFlattenedAudio;
    sourceOffset?: number;
    voiceNames: string[];
  }> = [];
  const transpose = Number.isFinite(audioTransposition)
    ? Math.round(audioTransposition)
    : 0;
  const repeatPasses =
    tunes.length === 1 ? abcRepeatPasses(renderPreparedSource) : undefined;

  for (const tune of tunes) {
    const flattened = tune.setUpAudio({
      chordsOff: true,
      midiTranspose: transpose,
    });
    const expanded = repeatPasses
      ? abcFlattenedAudioForPasses(flattened, repeatPasses)
      : flattened;
    timingItems.push({
      tune,
      flattened: expanded,
      sourceOffset: tuneOffsets[timingItems.length] ?? 0,
      voiceNames: abcVoiceNames(
        tune as AbcjsTuneForVoices,
        expanded.tracks.length,
        renderPreparedSource,
      ),
    });
  }

  const timeline = abcPlaybackTimelineFromFlattenedTunes(timingItems);
  if (!timeline.notes.length || timeline.duration <= 0) {
    throw new Error("ABC score has no playable notes");
  }

  const voiceCount = Math.max(
    ...timingItems.map((item) => item.flattened.tracks.length),
  );
  const voices = Array.from({ length: voiceCount }, (_, index) => ({
    index,
    id: `voice-${index + 1}`,
    name:
      timingItems
        .map((item) => item.voiceNames[index])
        .find((name) => name !== undefined) ?? `Voice ${index + 1}`,
  }));

  const midiParts: ScorePlaybackMidiPart[] = [];
  for (const [tuneIndex, item] of timingItems.entries()) {
    const secondsPerWholeNote = abcSecondsPerWholeNote(
      item.tune,
      item.flattened,
    );
    for (const trackIndex of item.flattened.tracks.keys()) {
      midiParts.push({
        midi: midiForFlattenedTrack(
          abcjs,
          item.tune as AbcjsTuneForMidi,
          item.flattened,
          trackIndex,
          secondsPerWholeNote,
        ),
        voiceIndex: trackIndex,
        tuneIndex,
        offsetSeconds: timeline.tunes[tuneIndex]?.start ?? 0,
      });
    }
  }

  return { midiParts, timeline, voices };
}
