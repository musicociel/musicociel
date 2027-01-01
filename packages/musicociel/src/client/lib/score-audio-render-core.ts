import { scoreRenderingAbortError } from "./score-audio-errors.js";
import {
  BasicMIDI,
  SoundBankLoader,
  SpessaSynthProcessor,
  SpessaSynthSequencer,
} from "spessasynth_core";

export interface RenderedScoreAudio {
  sampleRate: number;
  channels: Float32Array[];
  duration: number;
  musicalDuration: number;
  partDurations: number[];
}

export interface PositionedMidiPart {
  midi: ArrayBuffer | Uint8Array;
  offsetSeconds?: number;
}

export interface RenderScoreAudioOptions {
  sampleRate?: number;
  tailSeconds?: number;
  shouldCancel?: () => boolean;
}

function exactArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes;
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

export async function renderMidiPartsToMono(
  soundFontBytes: ArrayBuffer | Uint8Array,
  midiParts: readonly PositionedMidiPart[],
  options: RenderScoreAudioOptions = {},
): Promise<RenderedScoreAudio> {
  if (midiParts.length === 0) throw new Error("No MIDI data to render");
  const sampleRate = options.sampleRate ?? 48_000;
  const tailSeconds = options.tailSeconds ?? 1.25;
  const cancelled = () => {
    if (options.shouldCancel?.()) throw scoreRenderingAbortError();
  };

  cancelled();
  const soundBank = SoundBankLoader.fromArrayBuffer(
    exactArrayBuffer(soundFontBytes),
  );
  cancelled();
  const midis = midiParts.map((part) => ({
    midi: BasicMIDI.fromArrayBuffer(exactArrayBuffer(part.midi)),
    offsetSeconds: Math.max(0, part.offsetSeconds ?? 0),
  }));
  const partDurations = midis.map(({ midi }) => midi.duration);
  const musicalDuration = Math.max(
    0,
    ...midis.map(({ midi, offsetSeconds }) => offsetSeconds + midi.duration),
  );
  const sampleCount = Math.max(
    1,
    Math.ceil(sampleRate * (musicalDuration + tailSeconds)),
  );
  const mono = new Float32Array(sampleCount);
  const chunkLeft = new Float32Array(128);
  const chunkRight = new Float32Array(128);

  for (const { midi, offsetSeconds } of midis) {
    cancelled();
    const synth = new SpessaSynthProcessor(sampleRate, {
      eventsEnabled: false,
    });
    synth.soundBankManager.addSoundBank(soundBank, "main");
    await synth.ready;
    synth.setSystemParameter("autoAllocateVoices", true);

    const sequencer = new SpessaSynthSequencer(synth);
    sequencer.skipToFirstNoteOn = false;
    sequencer.loadNewSongList([midi]);
    sequencer.play();

    const outputOffset = Math.min(
      sampleCount,
      Math.max(0, Math.round(sampleRate * offsetSeconds)),
    );
    const targetSamples = Math.max(
      0,
      Math.min(
        sampleCount - outputOffset,
        Math.ceil(sampleRate * (midi.duration + tailSeconds)),
      ),
    );
    let filled = 0;
    while (filled < targetSamples) {
      cancelled();
      sequencer.processTick();
      const count = Math.min(128, targetSamples - filled);
      chunkLeft.fill(0);
      chunkRight.fill(0);
      synth.process(chunkLeft, chunkRight, 0, count);
      const outputStart = outputOffset + filled;
      for (let index = 0; index < count; index += 1) {
        mono[outputStart + index] +=
          ((chunkLeft[index] ?? 0) + (chunkRight[index] ?? 0)) * 0.5;
      }
      filled += count;
      if (filled % 262_144 < 128) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  return {
    sampleRate,
    channels: [mono],
    duration: sampleCount / sampleRate,
    musicalDuration,
    partDurations,
  };
}
