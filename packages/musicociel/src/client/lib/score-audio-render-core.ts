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

export async function renderMidiPartsToStereo(
  soundFontBytes: ArrayBuffer | Uint8Array,
  midiParts: readonly (ArrayBuffer | Uint8Array)[],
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
  const midis = midiParts.map((part) =>
    BasicMIDI.fromArrayBuffer(exactArrayBuffer(part)),
  );
  const partDurations = midis.map((midi) => midi.duration);
  const segmentSeconds = partDurations.map((duration, index) =>
    index === partDurations.length - 1 ? duration + tailSeconds : duration,
  );
  const segmentSamples = segmentSeconds.map((duration) =>
    Math.max(1, Math.ceil(sampleRate * duration)),
  );
  const sampleCount = segmentSamples.reduce((sum, count) => sum + count, 0);
  const left = new Float32Array(sampleCount);
  const right = new Float32Array(sampleCount);

  let outputOffset = 0;
  for (const [midiIndex, midi] of midis.entries()) {
    cancelled();
    const synth = new SpessaSynthProcessor(sampleRate, {
      eventsEnabled: false,
    });
    synth.soundBankManager.addSoundBank(soundBank, "main");
    await synth.ready;
    synth.setSystemParameter("autoAllocateVoices", true);

    const sequencer = new SpessaSynthSequencer(synth);
    sequencer.loadNewSongList([midi]);
    sequencer.play();

    const targetSamples = segmentSamples[midiIndex]!;
    let filled = 0;
    while (filled < targetSamples) {
      cancelled();
      sequencer.processTick();
      const count = Math.min(128, targetSamples - filled);
      synth.process(left, right, outputOffset + filled, count);
      filled += count;
      if (filled % 8192 < 128) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    outputOffset += targetSamples;
  }

  return {
    sampleRate,
    channels: [left, right],
    duration: sampleCount / sampleRate,
    musicalDuration: partDurations.reduce((sum, duration) => sum + duration, 0),
    partDurations,
  };
}
