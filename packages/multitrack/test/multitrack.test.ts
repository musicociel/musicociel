import { describe, expect, it, vi } from "vitest";
import {
  activeMarkerSection,
  clampGain,
  clampOffset,
  clampPan,
  computeClipSchedule,
  computeLoopWrap,
  computeRulerStep,
  computeTotalDuration,
  computeTrackSchedule,
  computeWaveformEnvelope,
  computeWaveformPeaks,
  effectiveTrackGains,
  formatTime,
  formatTimePrecise,
  markerTimeForSection,
  MultitrackEngine,
  newTrackId,
  normalizeTrackName,
  panToHrtfPosition,
  removeSectionMarker,
  removeTrackClip,
  resolveTrackClips,
  selectRecordingMimeType,
  sortMarkers,
  splitTrackClips,
  trimClipEnd,
  trimClipStart,
  upsertSectionMarker,
  type TrackConfig,
} from "../src/index.js";

describe("multitrack model helpers", () => {
  it("clamps gain, pan, and offset safely", () => {
    expect(clampGain(-1)).toBe(0);
    expect(clampGain(1.5)).toBe(1.5);
    expect(clampGain(5)).toBe(2);
    expect(clampGain(Number.NaN)).toBe(1);

    expect(clampPan(-2)).toBe(-1);
    expect(clampPan(0.25)).toBe(0.25);
    expect(clampPan(2)).toBe(1);
    expect(clampPan(Number.POSITIVE_INFINITY)).toBe(0);

    expect(clampOffset(0.12345)).toBe(0.123);
    expect(clampOffset(-0.0456)).toBe(-0.046);
    expect(clampOffset(Number.NaN)).toBe(0);
  });

  it("computes effective gains with mute and solo", () => {
    const base = [
      { id: "a", gain: 1, mute: false, solo: false },
      { id: "b", gain: 0.8, mute: true, solo: false },
      { id: "c", gain: 1.2, mute: false, solo: false },
    ];
    expect(Object.fromEntries(effectiveTrackGains(base))).toEqual({
      a: 1,
      b: 0,
      c: 1.2,
    });

    const withSolo = [
      { id: "a", gain: 1, mute: false, solo: false },
      { id: "b", gain: 0.8, mute: false, solo: true },
      { id: "c", gain: 1.2, mute: true, solo: true },
    ];
    expect(Object.fromEntries(effectiveTrackGains(withSolo))).toEqual({
      a: 0,
      b: 0.8,
      c: 0,
    });
  });

  it("extracts normalized waveform peaks and ruler steps", () => {
    expect(computeWaveformPeaks([], 16)).toEqual([]);
    expect(computeWaveformPeaks([new Float32Array(16)], 4)).toEqual([
      0, 0, 0, 0,
    ]);

    const left = new Float32Array([0.1, -0.2, 0.5, 0.0, 0.0, 0.0, -0.4, 0.2]);
    const right = new Float32Array([0.0, 0.0, 0.0, 0.0, 0.25, 0.0, 0.0, 0.0]);
    expect(computeWaveformPeaks([left, right], 4)).toEqual([0.4, 1, 0.5, 0.8]);

    expect(formatTimePrecise(0)).toBe("0:00.0");
    expect(formatTimePrecise(65.49)).toBe("1:05.4");
    expect(computeRulerStep(160).major).toBe(0.5);
    expect(computeRulerStep(40).major).toBe(2);
    expect(computeRulerStep(10).major).toBe(10);
    expect(computeRulerStep(0.5).major).toBe(300);

    expect(panToHrtfPosition(0)).toEqual({ x: 0, y: 0, z: -1.6 });
    expect(panToHrtfPosition(-1)).toEqual({ x: -1.6, y: 0, z: -0 });
    expect(panToHrtfPosition(1)).toEqual({ x: 1.6, y: 0, z: -0 });

    const env = computeWaveformEnvelope([left, right], 0, 8, 4, 0.5);
    expect(Array.from(env.mins)).toEqual([
      expect.closeTo(-0.4, 3),
      expect.closeTo(0, 3),
      expect.closeTo(0, 3),
      expect.closeTo(-0.8, 3),
    ]);
    expect(Array.from(env.maxs)).toEqual([
      expect.closeTo(0.2, 3),
      expect.closeTo(1, 3),
      expect.closeTo(0.5, 3),
      expect.closeTo(0.4, 3),
    ]);
  });

  it("trims, splits, deletes, and schedules non-destructive clips", () => {
    const initial = resolveTrackClips({ id: "t1", offset: 0 }, 10);
    expect(initial).toEqual([
      { id: "t1", start: 0, trimStart: 0, duration: 10 },
    ]);

    const trimmedStart = trimClipStart(initial[0]!, 1.5, 10);
    expect(trimmedStart).toEqual({
      id: "t1",
      start: 1.5,
      trimStart: 1.5,
      duration: 8.5,
    });

    const trimmedEnd = trimClipEnd(trimmedStart, 6.5, 10);
    expect(trimmedEnd).toEqual({
      id: "t1",
      start: 1.5,
      trimStart: 1.5,
      duration: 6.5,
    });

    const split = splitTrackClips([trimmedEnd], 4.5);
    expect(split).toHaveLength(2);
    expect(split[0]).toEqual({
      id: "t1",
      start: 1.5,
      trimStart: 1.5,
      duration: 3,
    });
    expect(split[1]).toMatchObject({
      start: 4.5,
      trimStart: 4.5,
      duration: 3.5,
    });

    expect(computeClipSchedule(0, split[0]!)).toEqual({
      delay: 1.5,
      bufferOffset: 1.5,
      duration: 3,
    });
    expect(computeClipSchedule(2.5, split[0]!)).toEqual({
      delay: 0,
      bufferOffset: 2.5,
      duration: 2,
    });
    expect(computeClipSchedule(5, split[0]!)).toBeNull();

    const afterDelete = removeTrackClip(split, split[0]!.id);
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0]?.start).toBe(4.5);
  });

  it("computes track playback schedules for positive, zero, and negative offsets", () => {
    expect(computeTrackSchedule(0, 0, 10)).toEqual({
      delay: 0,
      bufferOffset: 0,
      duration: 10,
    });
    expect(computeTrackSchedule(3, 0, 10)).toEqual({
      delay: 0,
      bufferOffset: 3,
      duration: 7,
    });
    expect(computeTrackSchedule(10, 0, 10)).toBeNull();
    expect(computeTrackSchedule(2, 5, 10)).toEqual({
      delay: 3,
      bufferOffset: 0,
      duration: 10,
    });
    expect(computeTrackSchedule(0, -0.05, 10)).toEqual({
      delay: 0,
      bufferOffset: 0.05,
      duration: 9.95,
    });
    expect(computeTrackSchedule(0, -10, 10)).toBeNull();
  });

  it("computes total duration across tracks with offsets", () => {
    expect(
      computeTotalDuration([
        { offset: 0, duration: 12 },
        { offset: 5, duration: 10 },
        { offset: -2, duration: 1 },
      ]),
    ).toBe(15);
    expect(computeTotalDuration([])).toBe(0);
  });

  it("manages section markers and resolves active section", () => {
    let markers = upsertSectionMarker([], 2, 24.5);
    markers = upsertSectionMarker(markers, 0, 0);
    markers = upsertSectionMarker(markers, 1, 12.125);
    expect(markers).toEqual([
      { time: 0, position: { section: 0 } },
      { time: 12.13, position: { section: 1 } },
      { time: 24.5, position: { section: 2 } },
    ]);

    expect(activeMarkerSection(markers, 0)).toBe(0);
    expect(activeMarkerSection(markers, 11.9)).toBe(0);
    expect(activeMarkerSection(markers, 12.13)).toBe(1);
    expect(activeMarkerSection(markers, 40)).toBe(2);
    expect(markerTimeForSection(markers, 1)).toBe(12.13);
    expect(markerTimeForSection(markers, 5)).toBeUndefined();

    markers = upsertSectionMarker(markers, 1, 15);
    expect(markerTimeForSection(markers, 1)).toBe(15);

    markers = removeSectionMarker(markers, 1);
    expect(markers.map((m) => m.position.section)).toEqual([0, 2]);

    expect(
      sortMarkers([
        { time: -1, position: { section: 0 } },
        { time: 5, position: { section: 1 } },
      ]),
    ).toEqual([{ time: 5, position: { section: 1 } }]);
  });

  it("computes A-B loop wrapping", () => {
    expect(computeLoopWrap(5, null)).toBeNull();
    expect(computeLoopWrap(5, { start: 2, end: 4, enabled: false })).toBeNull();
    expect(
      computeLoopWrap(3.5, { start: 2, end: 4, enabled: true }),
    ).toBeNull();
    expect(computeLoopWrap(4.01, { start: 2, end: 4, enabled: true })).toBe(2);
    expect(
      computeLoopWrap(2.02, { start: 2, end: 2.01, enabled: true }),
    ).toBeNull();
  });

  it("selects preferred native MediaRecorder MIME type", () => {
    expect(
      selectRecordingMimeType((mime) => mime === "audio/webm;codecs=opus"),
    ).toBe("audio/webm;codecs=opus");
    expect(selectRecordingMimeType((mime) => mime === "audio/mp4")).toBe(
      "audio/mp4",
    );
    expect(selectRecordingMimeType(() => false)).toBe("");
  });

  it("formats time and normalizes track names", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(65.9)).toBe("1:05");
    expect(formatTime(-5)).toBe("0:00");
    expect(normalizeTrackName("  Vocals  ", "Track 1")).toBe("Vocals");
    expect(normalizeTrackName("   ", "Track 1")).toBe("Track 1");
    expect(newTrackId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });
});

function createFakeAudioContext() {
  let currentTime = 0;
  const started: Array<{
    when: number;
    offset: number;
    duration: number;
    gain: number;
    pan: number;
  }> = [];
  const gainNodes: Array<{
    gain: { value: number; setValueAtTime: ReturnType<typeof vi.fn> };
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  const ctx = {
    get currentTime() {
      return currentTime;
    },
    set currentTime(value: number) {
      currentTime = value;
    },
    state: "running" as AudioContextState,
    baseLatency: 0.01,
    outputLatency: 0.02,
    destination: {},
    resume: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    decodeAudioData: vi.fn(async (raw: ArrayBuffer) => ({
      duration: Math.max(1, raw.byteLength / 1000),
      length: raw.byteLength,
      numberOfChannels: 1,
      sampleRate: 48000,
    })),
    createBuffer: vi.fn(
      (numberOfChannels: number, length: number, sampleRate: number) => {
        const data = Array.from(
          { length: numberOfChannels },
          () => new Float32Array(length),
        );
        return {
          duration: length / sampleRate,
          length,
          numberOfChannels,
          sampleRate,
          copyToChannel: vi.fn((source: Float32Array, channel: number) => {
            data[channel]?.set(source);
          }),
          getChannelData: (channel: number) => data[channel]!,
        };
      },
    ),
    createBufferSource: vi.fn(() => {
      let connectedGain: any;
      let connectedPan = 0;
      return {
        buffer: null as any,
        onended: null as null | (() => void),
        connect: vi.fn((node: any) => {
          connectedGain = node;
          return node;
        }),
        disconnect: vi.fn(),
        start: vi.fn((when = 0, offset = 0, duration = 0) => {
          started.push({
            when,
            offset,
            duration,
            gain: connectedGain?.gain.value ?? 1,
            pan: connectedPan,
          });
        }),
        stop: vi.fn(),
        _setPan(pan: number) {
          connectedPan = pan;
        },
      };
    }),
    createGain: vi.fn(() => {
      const node = {
        gain: {
          value: 1,
          setValueAtTime: vi.fn((value: number) => {
            node.gain.value = value;
          }),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn((dest: any) => dest),
        disconnect: vi.fn(),
      };
      gainNodes.push(node);
      return node;
    }),
    createStereoPanner: vi.fn(() => {
      const node = {
        pan: {
          value: 0,
          setValueAtTime: vi.fn((value: number) => {
            node.pan.value = value;
          }),
        },
        connect: vi.fn((dest: any) => dest),
        disconnect: vi.fn(),
      };
      return node;
    }),
  };

  return {
    ctx: ctx as unknown as AudioContext,
    setTime(t: number) {
      currentTime = t;
    },
    started,
    gainNodes,
  };
}

describe("MultitrackEngine", () => {
  it("loads tracks, plays with mixer gains, updates live, and seeks", async () => {
    const fake = createFakeAudioContext();
    const engine = new MultitrackEngine({
      createAudioContext: () => fake.ctx,
    });

    const trackA: TrackConfig = {
      id: "t1",
      name: "Guitar",
      gain: 0.9,
      pan: -0.3,
      mute: false,
      solo: false,
      offset: 0,
    };
    const trackB: TrackConfig = {
      id: "t2",
      name: "Voice",
      gain: 1.0,
      pan: 0.2,
      mute: false,
      solo: false,
      offset: 2,
    };

    await engine.loadTrack(trackA, new ArrayBuffer(10_000));
    await engine.loadTrack(trackB, new ArrayBuffer(8_000));

    expect(engine.getState().duration).toBe(10);
    expect(engine.getState().tracks).toHaveLength(2);

    engine.setMarkers([
      { time: 0, position: { section: 0 } },
      { time: 4, position: { section: 1 } },
    ]);

    await engine.play(0);
    expect(engine.getState().playing).toBe(true);
    expect(fake.started).toHaveLength(2);
    expect(fake.started[0]?.when).toBeCloseTo(0.03, 3);
    expect(fake.started[1]?.when).toBeCloseTo(2.03, 3);

    engine.setTrackConfig("t1", { mute: true });
    expect(fake.gainNodes[0]?.gain.setValueAtTime).toHaveBeenLastCalledWith(
      0,
      0,
    );

    engine.seek(5);
    expect(engine.getState().currentTime).toBe(5);
    expect(engine.getState().activeSection).toBe(1);

    engine.pause();
    expect(engine.getState().playing).toBe(false);
    engine.dispose();
  });

  it("loads generated stereo audio as a normal mixer track", async () => {
    const fake = createFakeAudioContext();
    const engine = new MultitrackEngine({
      createAudioContext: () => fake.ctx,
    });
    const left = new Float32Array(48_000);
    const right = new Float32Array(48_000);
    left[100] = 0.5;
    right[200] = -0.25;

    const loadingPromise = engine.loadGeneratedTrack(
      {
        id: "abc-score",
        name: "Score",
        gain: 0.7,
        pan: 0.1,
        mute: false,
        solo: false,
        offset: 0,
        generated: "abc-score",
      },
      Promise.resolve({ sampleRate: 48_000, channels: [left, right] }),
    );
    expect(engine.getState().tracks[0]).toMatchObject({
      id: "abc-score",
      generated: "abc-score",
      loaded: false,
    });
    const loaded = await loadingPromise;
    expect(loaded.error).toBeUndefined();
    expect(loaded.duration).toBeCloseTo(1, 3);
    expect(engine.getState().duration).toBeCloseTo(1, 3);
    expect(engine.getState().tracks[0]?.peaks.length).toBeGreaterThan(0);

    await engine.play(0);
    expect(fake.started).toHaveLength(1);
    expect(fake.started[0]?.duration).toBeCloseTo(1, 3);
    engine.dispose();
  });

  it("preserves mixer edits made while generated audio is rendering", async () => {
    const fake = createFakeAudioContext();
    const engine = new MultitrackEngine({
      createAudioContext: () => fake.ctx,
    });
    let resolveAudio!: (value: {
      sampleRate: number;
      channels: Float32Array<ArrayBuffer>[];
    }) => void;
    const audio = new Promise<{
      sampleRate: number;
      channels: Float32Array<ArrayBuffer>[];
    }>((resolve) => {
      resolveAudio = resolve;
    });
    const loading = engine.loadGeneratedTrack(
      {
        id: "abc-score",
        name: "Score",
        gain: 1,
        pan: 0,
        mute: false,
        solo: false,
        offset: 0,
        generated: "abc-score",
      },
      audio,
    );
    engine.setTrackConfig("abc-score", {
      gain: 0.4,
      pan: -0.5,
      mute: true,
      offset: 0.25,
    });
    resolveAudio({
      sampleRate: 48_000,
      channels: [new Float32Array(48_000), new Float32Array(48_000)],
    });
    await loading;
    expect(engine.getState().tracks[0]).toMatchObject({
      gain: 0.4,
      pan: -0.5,
      mute: true,
      offset: 0.25,
      loaded: true,
    });
    engine.dispose();
  });

  it("records an overdub take with latency-compensated suggestedOffset", async () => {
    const fake = createFakeAudioContext();
    const stopTrack = vi.fn();
    let onData: ((event: BlobEvent) => void) | null = null;
    const stopListeners: Array<() => void> = [];
    const fakeRecorder = {
      state: "inactive",
      mimeType: "audio/webm;codecs=opus",
      set ondataavailable(fn: ((event: BlobEvent) => void) | null) {
        onData = fn;
      },
      addEventListener: vi.fn((event: string, fn: () => void) => {
        if (event === "stop") stopListeners.push(fn);
      }),
      start: vi.fn(() => {
        fakeRecorder.state = "recording";
      }),
      stop: vi.fn(() => {
        fakeRecorder.state = "inactive";
        onData?.({
          data: new Blob([new Uint8Array([1, 2, 3, 4])], {
            type: "audio/webm;codecs=opus",
          }),
        } as BlobEvent);
        for (const listener of stopListeners) listener();
      }),
    };

    const engine = new MultitrackEngine({
      createAudioContext: () => fake.ctx,
      getUserMedia: async () =>
        ({
          getTracks: () => [{ stop: stopTrack }],
        }) as unknown as MediaStream,
      createMediaRecorder: () => fakeRecorder as unknown as MediaRecorder,
      isMimeTypeSupported: (mime) => mime === "audio/webm;codecs=opus",
    });

    await engine.loadTrack(
      {
        id: "backing",
        name: "Backing",
        gain: 1,
        pan: 0,
        mute: false,
        solo: false,
        offset: 0,
      },
      new ArrayBuffer(10_000),
    );
    engine.seek(2);

    await engine.startRecording({ latencyMs: 50 });
    expect(engine.getState().recording).toBe(true);
    expect(engine.getState().playing).toBe(true);

    fake.setTime(4.5);
    const take = await engine.stopRecording();
    expect(take).not.toBeNull();
    expect(take?.mimeType).toBe("audio/webm;codecs=opus");
    expect(take?.duration).toBeCloseTo(4.5, 2);
    expect(take?.suggestedOffset).toBeCloseTo(1.95, 3);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(engine.getState().recording).toBe(false);
    expect(engine.getState().currentTime).toBe(2);

    engine.dispose();
  });

  it("uses HRTF PannerNode when spatialMode is hrtf", async () => {
    const hrtfPanners: Array<{
      panningModel: string;
      posX: number;
      posZ: number;
    }> = [];
    const fake = createFakeAudioContext();
    const ctxWithHrtf = Object.assign(fake.ctx, {
      createPanner: () => {
        const record = { panningModel: "equalpower", posX: 0, posZ: 0 };
        hrtfPanners.push(record);
        return {
          get panningModel() {
            return record.panningModel;
          },
          set panningModel(value: string) {
            record.panningModel = value;
          },
          distanceModel: "inverse",
          refDistance: 1,
          rolloffFactor: 1,
          positionX: {
            setValueAtTime: (value: number) => {
              record.posX = value;
            },
          },
          positionY: { setValueAtTime: vi.fn() },
          positionZ: {
            setValueAtTime: (value: number) => {
              record.posZ = value;
            },
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        } as unknown as PannerNode;
      },
    });

    const engine = new MultitrackEngine({
      createAudioContext: () => ctxWithHrtf,
    });
    await engine.loadTrack(
      {
        id: "t1",
        name: "Guitar",
        gain: 1,
        pan: -0.5,
        mute: false,
        solo: false,
        offset: 0,
      },
      new ArrayBuffer(4000),
    );
    engine.setSpatialMode("hrtf");
    expect(engine.getState().spatialMode).toBe("hrtf");
    await engine.play();
    expect(hrtfPanners).toHaveLength(1);
    expect(hrtfPanners[0]?.panningModel).toBe("HRTF");
    expect(hrtfPanners[0]?.posX).toBeLessThan(0);
    expect(hrtfPanners[0]?.posZ).toBeLessThan(0);

    engine.setTrackConfig("t1", { pan: 1 });
    expect(hrtfPanners[0]?.posX).toBeCloseTo(1.6, 2);

    engine.dispose();
  });
});
