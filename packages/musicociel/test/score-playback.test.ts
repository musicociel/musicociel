import { readFile } from "node:fs/promises";
import { BasicMIDI } from "spessasynth_core";
import { describe, expect, it } from "vitest";
import {
  abcPlaybackPositionAt,
  abcPlaybackPositionsAt,
  abcPlaybackTimeAtPosition,
} from "../src/core/abc-playback.js";
import { renderMidiPartsToMono } from "../src/client/lib/score-audio-render-core.js";
import {
  abcAudioTransposition,
  abcTransposition,
} from "../src/client/lib/abc.js";
import { prepareScorePlayback } from "../src/client/lib/score-playback.js";

const simpleAbc = "X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\nC D E F|G4|]";

function parseMidiPart(part: { midi: Uint8Array }): BasicMIDI {
  const bytes = part.midi;
  return BasicMIDI.fromArrayBuffer(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

function midiNoteOnPitches(part: { midi: Uint8Array }): number[] {
  const midi = parseMidiPart(part);
  return midi.tracks.flatMap((track) =>
    track.events
      .filter((event) => (event.statusByte & 0xf0) === 0x90)
      .map((event) => event.data[0] ?? -1),
  );
}

describe("ABC score playback preparation", () => {
  it("keeps capo out of the sounding score transposition", () => {
    expect(abcAudioTransposition("C", "D", 0)).toBe(2);
    expect(abcTransposition("C", "D", 0, 2)).toBe(0);
  });

  it("keeps written notation only and applies MIDI transposition", async () => {
    const chorded = 'X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\n"C"C4|]';
    const prepared = await prepareScorePlayback(chorded, 2);
    expect(prepared.timeline.notes).toHaveLength(1);
    expect(prepared.timeline.notes[0]?.pitch).toBe(62);
    expect(prepared.midiParts).toHaveLength(1);
    expect(prepared.midiParts[0]?.midi.byteLength).toBeGreaterThan(20);
    expect(midiNoteOnPitches(prepared.midiParts[0]!)).toEqual([62]);
  });

  it("matches MIDI duration in common and compound meters", async () => {
    for (const [meter, tempo, expected] of [
      ["4/4", "1/4=120", 1.5],
      ["6/8", "3/8=120", 1],
      ["6/8", "1/4=120", 1.5],
    ] as const) {
      const abc = `X:1\nM:${meter}\nL:1/8\nQ:${tempo}\nK:C\nC D E F G A|`;
      const prepared = await prepareScorePlayback(abc, 0);
      expect(prepared.timeline.duration).toBeCloseTo(expected, 3);
      expect(parseMidiPart(prepared.midiParts[0]!).duration).toBeCloseTo(
        expected,
        3,
      );
    }
  });

  it("matches MIDI duration for a half-note tempo in cut time", async () => {
    const abc = "X:1\nM:2/2\nL:1/16\nQ:1/2=56\nK:C\nC8 E4 D4|G16|]";
    const prepared = await prepareScorePlayback(abc, 0);
    const expected = (120 / 56) * 2;
    expect(prepared.timeline.duration).toBeCloseTo(expected, 3);
    expect(parseMidiPart(prepared.midiParts[0]!).duration).toBeCloseTo(
      expected,
      3,
    );
  });

  it("expands NWCTXT full-tune repeat pass metadata", async () => {
    const abc = [
      "X:1",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "%musicociel-repeat-passes 3",
      "C4 :|",
    ].join("\n");
    const prepared = await prepareScorePlayback(abc, 0);
    expect(prepared.midiParts).toHaveLength(1);
    expect(prepared.timeline.duration).toBeCloseTo(6, 3);
    expect(prepared.timeline.notes.map((note) => note.start)).toEqual([
      0, 2, 4,
    ]);
    expect(
      new Set(prepared.timeline.notes.map((note) => note.startChar)).size,
    ).toBe(1);
    for (const part of prepared.midiParts)
      expect(parseMidiPart(part).duration).toBeCloseTo(6, 3);
  });

  it("concatenates multi-tune playback and preserves multi-voice timing", async () => {
    const abc = [
      "X:1",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "V:1",
      "C D E F|",
      "V:2",
      "E,4|",
      "",
      "",
      "% arbitrary inter-tune spacing",
      "X:2",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "G4|",
    ].join("\n");
    const prepared = await prepareScorePlayback(abc, 0);
    expect(prepared.midiParts).toHaveLength(3);
    expect(
      prepared.midiParts.filter((part) => part.tuneIndex === 0),
    ).toHaveLength(2);
    expect(
      prepared.midiParts.filter((part) => part.tuneIndex === 1),
    ).toHaveLength(1);
    expect(
      prepared.midiParts.find((part) => part.tuneIndex === 1)?.offsetSeconds,
    ).toBeCloseTo(2, 3);
    expect(prepared.timeline.tunes).toHaveLength(2);
    expect(prepared.timeline.tunes[1]?.start).toBeCloseTo(
      prepared.timeline.tunes[0]!.duration,
      3,
    );
    expect(prepared.timeline.duration).toBeCloseTo(4, 3);
    expect(prepared.timeline.notes.length).toBeGreaterThanOrEqual(6);
    const secondTuneNote = prepared.timeline.notes.find(
      (note) => note.tuneIndex === 1,
    );
    expect(secondTuneNote?.start).toBeCloseTo(2, 3);
    const secondTuneOnly = await prepareScorePlayback(
      abc.slice(abc.indexOf("X:2")),
      0,
    );
    expect(secondTuneNote?.startChar).toBe(
      secondTuneOnly.timeline.notes[0]?.startChar,
    );
    expect(
      abcPlaybackTimeAtPosition(prepared.timeline, {
        tuneIndex: secondTuneNote?.tuneIndex ?? 0,
        startChar: secondTuneNote?.startChar ?? 0,
      }),
    ).toBeCloseTo(2, 3);
  });

  it("extracts explicit ABC voices as independent mixer voices", async () => {
    const abc = [
      "X:1",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "%%score (1 2)",
      '%musicociel-voice-name {"index":1,"name":"Lower"}',
      'V:1 clef=treble name="Upper"',
      "V:2 clef=treble",
      "V:1",
      "C4|",
      "V:2",
      "E,4|",
    ].join("\n");
    const prepared = await prepareScorePlayback(abc, 0);
    expect(prepared.voices).toEqual([
      { index: 0, id: "voice-1", name: "Upper" },
      { index: 1, id: "voice-2", name: "Lower" },
    ]);
    expect(prepared.midiParts).toHaveLength(2);
    expect(prepared.midiParts.map((part) => part.voiceIndex)).toEqual([0, 1]);
    expect(midiNoteOnPitches(prepared.midiParts[0]!)).toEqual([60]);
    expect(midiNoteOnPitches(prepared.midiParts[1]!)).toEqual([52]);
    expect(
      new Set(prepared.timeline.notes.map((note) => note.voiceIndex)),
    ).toEqual(new Set([0, 1]));
  });

  it("keeps simultaneous voice positions independent", async () => {
    const abc = [
      "X:1",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "%%score (1 2)",
      "V:1",
      "C4|",
      "V:2",
      "E,4|",
    ].join("\n");
    const prepared = await prepareScorePlayback(abc, 0);
    const positions = abcPlaybackPositionsAt(prepared.timeline, 0.1);
    expect(positions).toHaveLength(2);
    expect(positions.map((position) => position.voiceIndex).sort()).toEqual([
      0, 1,
    ]);
  });

  it("keeps MIDI open through trailing notated rests", async () => {
    const abc = "X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\nC z3|]";
    const prepared = await prepareScorePlayback(abc, 0);
    expect(parseMidiPart(prepared.midiParts[0]!).duration).toBeCloseTo(2, 3);
  });

  it("rejects tunes without playable written notes", async () => {
    await expect(
      prepareScorePlayback('X:1\nM:4/4\nL:1/4\nK:C\n"C"z4|]', 0),
    ).rejects.toThrow("no playable notes");
  });

  it("maps playback time to source positions and positions back to time", async () => {
    const prepared = await prepareScorePlayback(simpleAbc, 0);
    const first = prepared.timeline.notes[0]!;
    const second = prepared.timeline.notes[1]!;
    expect(abcPlaybackPositionAt(prepared.timeline, 0)).toMatchObject({
      tuneIndex: first.tuneIndex,
      startChar: first.startChar,
    });
    expect(
      abcPlaybackPositionAt(prepared.timeline, second.start + 0.01),
    ).toMatchObject({
      tuneIndex: second.tuneIndex,
      startChar: second.startChar,
    });
    expect(
      abcPlaybackTimeAtPosition(prepared.timeline, {
        tuneIndex: second.tuneIndex,
        startChar: second.startChar,
      }),
    ).toBeCloseTo(second.start, 3);
  });
});

describe("offline score rendering", () => {
  it("renders nonzero mono audio from generated MIDI", async () => {
    const prepared = await prepareScorePlayback(simpleAbc, 0);
    const soundFont = await readFile(
      "node_modules/generaluser/GeneralUser.sf2",
    );
    const rendered = await renderMidiPartsToMono(
      soundFont.buffer.slice(
        soundFont.byteOffset,
        soundFont.byteOffset + soundFont.byteLength,
      ),
      prepared.midiParts,
      { sampleRate: 24_000, tailSeconds: 0.1 },
    );
    expect(rendered.channels).toHaveLength(1);
    expect(rendered.duration).toBeGreaterThan(
      prepared.timeline.duration + 0.05,
    );
    const left = rendered.channels[0]!;
    let peak = 0;
    for (let index = 0; index < left.length; index += 100) {
      peak = Math.max(peak, Math.abs(left[index] ?? 0));
    }
    expect(peak).toBeGreaterThan(0.001);
  }, 10_000);

  it("preserves leading silence before a voice's first note", async () => {
    const abc = [
      "X:1",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "%%score (1 2)",
      "V:1",
      "C4 z4|]",
      "V:2",
      "z4 E4|]",
    ].join("\n");
    const prepared = await prepareScorePlayback(abc, 0);
    const lowerPart = prepared.midiParts.filter(
      (part) => part.voiceIndex === 1,
    );
    expect(lowerPart).toHaveLength(1);
    const soundFont = await readFile(
      "node_modules/generaluser/GeneralUser.sf2",
    );
    const rendered = await renderMidiPartsToMono(
      soundFont.buffer.slice(
        soundFont.byteOffset,
        soundFont.byteOffset + soundFont.byteLength,
      ),
      lowerPart,
      { sampleRate: 8_000, tailSeconds: 0.05 },
    );
    const peakInRange = (start: number, end: number) => {
      const channel = rendered.channels[0]!;
      let peak = 0;
      for (
        let index = Math.floor(start * rendered.sampleRate);
        index < Math.floor(end * rendered.sampleRate);
        index += 1
      ) {
        peak = Math.max(peak, Math.abs(channel[index] ?? 0));
      }
      return peak;
    };
    expect(peakInRange(0, 1.8)).toBeLessThan(0.0001);
    expect(peakInRange(2.0, 2.4)).toBeGreaterThan(0.001);
  }, 10_000);

  it("renders multiple tunes sequentially into one mono buffer", async () => {
    const abc = [
      "X:1",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "C|]",
      "X:2",
      "M:4/4",
      "L:1/4",
      "Q:1/4=120",
      "K:C",
      "G|]",
    ].join("\n");
    const prepared = await prepareScorePlayback(abc, 0);
    const soundFont = await readFile(
      "node_modules/generaluser/GeneralUser.sf2",
    );
    const rendered = await renderMidiPartsToMono(
      soundFont.buffer.slice(
        soundFont.byteOffset,
        soundFont.byteOffset + soundFont.byteLength,
      ),
      prepared.midiParts,
      { sampleRate: 24_000, tailSeconds: 0.05 },
    );
    expect(rendered.duration).toBeCloseTo(prepared.timeline.duration + 0.05, 2);
    const peakInRange = (start: number, end: number) => {
      const left = rendered.channels[0]!;
      let peak = 0;
      for (
        let index = Math.floor(start * rendered.sampleRate);
        index < Math.floor(end * rendered.sampleRate);
        index += 10
      ) {
        peak = Math.max(peak, Math.abs(left[index] ?? 0));
      }
      return peak;
    };
    expect(peakInRange(0, 0.45)).toBeGreaterThan(0.001);
    expect(peakInRange(0.5, 0.95)).toBeGreaterThan(0.001);
  }, 10_000);

  it("stops rendering when cancellation is requested", async () => {
    const prepared = await prepareScorePlayback(simpleAbc, 0);
    const soundFont = await readFile(
      "node_modules/generaluser/GeneralUser.sf2",
    );
    let checks = 0;
    await expect(
      renderMidiPartsToMono(
        soundFont.buffer.slice(
          soundFont.byteOffset,
          soundFont.byteOffset + soundFont.byteLength,
        ),
        prepared.midiParts,
        {
          sampleRate: 24_000,
          tailSeconds: 0.1,
          shouldCancel: () => ++checks > 1,
        },
      ),
    ).rejects.toThrow("Score rendering cancelled");
    expect(checks).toBeGreaterThan(1);
  }, 10_000);
});
