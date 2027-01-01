import {
  activeMarkerSection,
  clampGain,
  clampOffset,
  clampPan,
  computeClipSchedule,
  computeLoopWrap,
  computeTotalDuration,
  computeWaveformEnvelope,
  computeWaveformPeaks,
  effectiveTrackGains,
  panToHrtfPosition,
  resolveTrackClips,
  selectRecordingMimeType,
  sortMarkers,
  type LoopRange,
  type MultitrackState,
  type RecordedTake,
  type SectionMarker,
  type SpatialMode,
  type TrackConfig,
  type TrackState,
  type WaveformEnvelope,
} from "./model.js";

export interface RecordingOptions {
  deviceId?: string;
  countInBeats?: number;
  bpm?: number;
  latencyMs?: number;
}

export interface MultitrackDependencies {
  createAudioContext?: () => AudioContext;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createMediaRecorder?: (
    stream: MediaStream,
    options?: MediaRecorderOptions,
  ) => MediaRecorder;
  isMimeTypeSupported?: (mimeType: string) => boolean;
}

export interface GeneratedTrackAudio {
  sampleRate: number;
  channels: readonly Float32Array<ArrayBuffer>[];
}

interface LoadedTrack {
  config: TrackConfig;
  buffer?: AudioBuffer;
  duration: number;
  loaded: boolean;
  peaks: number[];
  maxPeak: number;
  error?: string;
}

function getBufferChannels(buffer: AudioBuffer): Float32Array[] {
  if (typeof buffer.getChannelData !== "function" || !buffer.numberOfChannels) {
    return [];
  }
  const channels: Float32Array[] = [];
  const count = Math.min(2, buffer.numberOfChannels);
  for (let i = 0; i < count; i += 1) {
    channels.push(buffer.getChannelData(i));
  }
  return channels;
}

function computeBufferMaxPeak(channels: readonly Float32Array[]): number {
  let maxPeak = 0;
  for (const data of channels) {
    const stride =
      data.length > 200_000 ? Math.floor(data.length / 100_000) : 1;
    for (let i = 0; i < data.length; i += stride) {
      const v = Math.abs(data[i] ?? 0);
      if (v > maxPeak) maxPeak = v;
    }
  }
  return maxPeak;
}

function extractBufferPeaks(buffer: AudioBuffer): {
  peaks: number[];
  maxPeak: number;
} {
  const channels = getBufferChannels(buffer);
  if (channels.length === 0) return { peaks: [], maxPeak: 0 };
  return {
    peaks: computeWaveformPeaks(channels, 320),
    maxPeak: computeBufferMaxPeak(channels),
  };
}

interface ActiveTrackNode {
  sources: AudioBufferSourceNode[];
  gain: GainNode;
  stereoPanner?: StereoPannerNode;
  hrtfPanner?: PannerNode;
}

function applyHrtfPosition(
  panner: PannerNode,
  pan: number,
  time: number,
): void {
  const pos = panToHrtfPosition(pan);
  if (panner.positionX && panner.positionY && panner.positionZ) {
    panner.positionX.setValueAtTime(pos.x, time);
    panner.positionY.setValueAtTime(pos.y, time);
    panner.positionZ.setValueAtTime(pos.z, time);
  } else if (typeof panner.setPosition === "function") {
    panner.setPosition(pos.x, pos.y, pos.z);
  }
}

const START_AHEAD_SECONDS = 0.03;
const TICK_INTERVAL_MS = 40;

export class MultitrackEngine {
  private readonly deps: MultitrackDependencies;
  private context: AudioContext | undefined;
  private readonly tracks = new Map<string, LoadedTrack>();
  private readonly trackOrder: string[] = [];
  private readonly activeNodes = new Map<string, ActiveTrackNode>();
  private readonly listeners = new Set<(state: MultitrackState) => void>();

  private markers: SectionMarker[] = [];
  private loop: LoopRange | null = null;
  private spatialMode: SpatialMode = "stereo";
  private playing = false;
  private recording = false;
  private countingIn = false;
  private countInBeat = 0;
  private previewing = false;
  private currentTime = 0;
  private inputLevel = 0;

  private playbackBaseContextTime = 0;
  private playbackBasePlayhead = 0;
  private tickTimer: ReturnType<typeof setInterval> | undefined;

  private mediaStream: MediaStream | undefined;
  private mediaRecorder: MediaRecorder | undefined;
  private recordedChunks: Blob[] = [];
  private recordingMimeType = "";
  private recordStartPlayhead = 0;
  private recordStartContextTime = 0;
  private recordLatencySeconds = 0;
  private analyser: AnalyserNode | undefined;
  private micSource: MediaStreamAudioSourceNode | undefined;
  private countInAbort: { cancelled: boolean } | undefined;
  private previewSource: AudioBufferSourceNode | undefined;

  constructor(deps: MultitrackDependencies = {}) {
    this.deps = deps;
  }

  subscribe(listener: (state: MultitrackState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): MultitrackState {
    const trackStates: TrackState[] = this.trackOrder
      .map((id) => this.tracks.get(id))
      .filter((entry): entry is LoadedTrack => Boolean(entry))
      .map((entry) => ({
        ...entry.config,
        duration: entry.duration,
        loaded: entry.loaded,
        peaks: entry.peaks,
        clips: resolveTrackClips(entry.config, entry.duration),
        ...(entry.error ? { error: entry.error } : {}),
      }));
    const duration = computeTotalDuration(trackStates);
    return {
      playing: this.playing,
      recording: this.recording,
      countingIn: this.countingIn,
      countInBeat: this.countInBeat,
      previewing: this.previewing,
      currentTime: this.currentTime,
      duration,
      loop: this.loop ? { ...this.loop } : null,
      spatialMode: this.spatialMode,
      activeSection: activeMarkerSection(this.markers, this.currentTime),
      inputLevel: this.inputLevel,
      tracks: trackStates,
      markers: this.markers,
    };
  }

  async loadTrack(
    config: TrackConfig,
    data: Blob | ArrayBuffer,
  ): Promise<TrackState> {
    const { normalized, entry } = this.beginTrackLoad(config);
    try {
      const ctx = this.ensureContext();
      const raw = data instanceof ArrayBuffer ? data : await data.arrayBuffer();
      const buffer = await ctx.decodeAudioData(raw.slice(0));
      return this.completeTrackLoad(normalized, entry, buffer);
    } catch (cause) {
      return this.failTrackLoad(
        normalized,
        entry,
        cause instanceof Error ? cause.message : "Could not decode audio",
      );
    }
  }

  async loadGeneratedTrack(
    config: TrackConfig,
    data: GeneratedTrackAudio | Promise<GeneratedTrackAudio>,
  ): Promise<TrackState> {
    const { normalized, entry } = this.beginTrackLoad(config);
    try {
      const audio = await data;
      if (
        !Number.isFinite(audio.sampleRate) ||
        audio.sampleRate <= 0 ||
        audio.channels.length === 0 ||
        audio.channels[0]?.length === 0
      ) {
        throw new Error("Generated score audio is empty");
      }
      const length = audio.channels[0]!.length;
      if (audio.channels.some((channel) => channel.length !== length)) {
        throw new Error("Generated score audio channels differ in length");
      }
      const ctx = this.ensureContext();
      const buffer = ctx.createBuffer(
        audio.channels.length,
        length,
        audio.sampleRate,
      );
      for (const [index, channel] of audio.channels.entries()) {
        buffer.copyToChannel(channel, index);
      }
      return this.completeTrackLoad(normalized, entry, buffer);
    } catch (cause) {
      return this.failTrackLoad(
        normalized,
        entry,
        cause instanceof Error
          ? cause.message
          : "Could not render generated audio",
      );
    }
  }

  private beginTrackLoad(config: TrackConfig): {
    normalized: TrackConfig;
    entry: LoadedTrack;
  } {
    const normalized: TrackConfig = {
      id: config.id,
      name: config.name,
      gain: clampGain(config.gain),
      pan: clampPan(config.pan),
      mute: Boolean(config.mute),
      solo: Boolean(config.solo),
      offset:
        config.clips && config.clips.length > 0
          ? clampOffset(config.clips[0]!.start)
          : clampOffset(config.offset),
      ...(config.clips !== undefined ? { clips: config.clips } : {}),
      ...(config.generated !== undefined
        ? { generated: config.generated }
        : {}),
    };
    const entry: LoadedTrack = {
      config: normalized,
      duration: 0,
      loaded: false,
      peaks: [],
      maxPeak: 0,
    };
    if (!this.tracks.has(config.id)) this.trackOrder.push(config.id);
    this.tracks.set(config.id, entry);
    this.emit();
    return { normalized, entry };
  }

  private completeTrackLoad(
    normalized: TrackConfig,
    entry: LoadedTrack,
    buffer: AudioBuffer,
  ): TrackState {
    const { peaks, maxPeak } = extractBufferPeaks(buffer);
    const latest = this.tracks.get(normalized.id);
    if (!latest || latest !== entry) {
      return {
        ...normalized,
        duration: buffer.duration,
        loaded: true,
        peaks,
        clips: resolveTrackClips(normalized, buffer.duration),
      };
    }
    entry.buffer = buffer;
    entry.duration = buffer.duration;
    entry.loaded = true;
    entry.peaks = peaks;
    entry.maxPeak = maxPeak;
    entry.config = {
      ...latest.config,
      ...(latest.config.clips !== undefined
        ? { clips: resolveTrackClips(latest.config, entry.duration) }
        : {}),
    };
    delete entry.error;
    if (this.playing) this.restartPlaybackAt(this.computePlayhead());
    this.emit();
    return {
      ...entry.config,
      duration: entry.duration,
      loaded: true,
      peaks: entry.peaks,
      clips: resolveTrackClips(entry.config, entry.duration),
    };
  }

  private failTrackLoad(
    normalized: TrackConfig,
    entry: LoadedTrack,
    message: string,
  ): TrackState {
    if (this.tracks.get(normalized.id) === entry) {
      entry.error = message;
      entry.loaded = false;
      this.emit();
    }
    return {
      ...entry.config,
      duration: 0,
      loaded: false,
      peaks: [],
      clips: [],
      error: message,
    };
  }

  getTrackWaveformEnvelope(
    id: string,
    trimStartSec: number,
    durationSec: number,
    columnCount: number,
  ): WaveformEnvelope | null {
    const entry = this.tracks.get(id);
    if (!entry?.buffer || entry.duration <= 0) return null;
    const channels = getBufferChannels(entry.buffer);
    if (channels.length === 0) return null;
    const sampleRate = entry.buffer.sampleRate || 44100;
    const startSample = Math.max(0, Math.floor(trimStartSec * sampleRate));
    const endSample = Math.min(
      entry.buffer.length,
      Math.ceil((trimStartSec + durationSec) * sampleRate),
    );
    return computeWaveformEnvelope(
      channels,
      startSample,
      endSample,
      columnCount,
      entry.maxPeak,
    );
  }

  setTrackConfig(id: string, patch: Partial<Omit<TrackConfig, "id">>): void {
    const entry = this.tracks.get(id);
    if (!entry) return;
    const previousOffset = entry.config.offset;
    const hadClipsChange = patch.clips !== undefined;
    let nextClips = entry.config.clips;
    let nextOffset =
      patch.offset !== undefined
        ? clampOffset(patch.offset)
        : entry.config.offset;

    if (patch.clips !== undefined) {
      nextClips =
        entry.duration > 0
          ? resolveTrackClips(
              { ...entry.config, clips: patch.clips },
              entry.duration,
            )
          : patch.clips;
      if (patch.offset === undefined && nextClips.length > 0) {
        nextOffset = nextClips[0]!.start;
      }
    } else if (patch.offset !== undefined && entry.config.clips !== undefined) {
      const delta = nextOffset - previousOffset;
      nextClips = entry.config.clips.map((clip) => ({
        ...clip,
        start: clampOffset(clip.start + delta),
      }));
    }

    entry.config = {
      ...entry.config,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.gain !== undefined ? { gain: clampGain(patch.gain) } : {}),
      ...(patch.pan !== undefined ? { pan: clampPan(patch.pan) } : {}),
      ...(patch.mute !== undefined ? { mute: Boolean(patch.mute) } : {}),
      ...(patch.solo !== undefined ? { solo: Boolean(patch.solo) } : {}),
      offset: nextOffset,
      ...(nextClips !== undefined ? { clips: nextClips } : {}),
    };

    if (
      this.playing &&
      (entry.config.offset !== previousOffset || hadClipsChange)
    ) {
      this.restartPlaybackAt(this.computePlayhead());
    } else {
      this.applyMixToActiveNodes();
    }
    this.emit();
  }

  removeTrack(id: string): void {
    const active = this.activeNodes.get(id);
    if (active) {
      this.stopNode(active);
      this.activeNodes.delete(id);
    }
    this.tracks.delete(id);
    const index = this.trackOrder.indexOf(id);
    if (index >= 0) this.trackOrder.splice(index, 1);
    const duration = this.totalDuration();
    if (this.currentTime > duration && !this.recording) {
      this.currentTime = duration;
    }
    if (this.playing && this.tracks.size === 0 && !this.recording) {
      this.pause();
      return;
    }
    this.applyMixToActiveNodes();
    this.emit();
  }

  clearTracks(): void {
    this.stop();
    this.stopPreview();
    this.tracks.clear();
    this.trackOrder.length = 0;
    this.currentTime = 0;
    this.emit();
  }

  setMarkers(markers: readonly SectionMarker[]): void {
    this.markers = sortMarkers(markers);
    this.emit();
  }

  setSpatialMode(mode: SpatialMode): void {
    const next: SpatialMode = mode === "hrtf" ? "hrtf" : "stereo";
    if (this.spatialMode === next) return;
    this.spatialMode = next;
    if (this.playing) this.restartPlaybackAt(this.computePlayhead());
    this.emit();
  }

  setLoop(loop: LoopRange | null): void {
    this.loop = loop
      ? {
          start: Math.max(0, loop.start),
          end: Math.max(0, loop.end),
          enabled: Boolean(loop.enabled),
        }
      : null;
    this.emit();
  }

  async unlockAudio(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") await ctx.resume();
  }

  async play(fromTime?: number): Promise<void> {
    this.stopPreview();
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") await ctx.resume();
    const duration = this.totalDuration();
    if (duration <= 0 && !this.recording) return;

    let start =
      fromTime !== undefined ? Math.max(0, fromTime) : this.currentTime;
    if (!this.recording && duration > 0 && start >= duration) {
      start = this.loop?.enabled ? this.loop.start : 0;
    }
    this.playing = true;
    this.restartPlaybackAt(start);
    this.startTicker();
    this.emit();
  }

  pause(): void {
    if (!this.playing) return;
    this.currentTime = this.computePlayhead();
    this.playing = false;
    this.stopAllNodes();
    if (!this.recording) this.stopTicker();
    this.emit();
  }

  stop(): void {
    this.stopPreview();
    this.playing = false;
    this.stopAllNodes();
    if (!this.recording) this.stopTicker();
    this.currentTime = this.loop?.enabled ? this.loop.start : 0;
    this.emit();
  }

  seek(time: number): void {
    if (this.recording) return;
    const duration = this.totalDuration();
    const clamped = Math.max(0, Math.min(duration || 0, time));
    this.currentTime = clamped;
    if (this.playing) {
      this.restartPlaybackAt(clamped);
    }
    this.emit();
  }

  async startRecording(options: RecordingOptions = {}): Promise<void> {
    if (this.recording || this.countingIn) return;
    this.stopPreview();
    this.pause();

    const getUserMedia =
      this.deps.getUserMedia ??
      ((constraints: MediaStreamConstraints) => {
        if (!navigator.mediaDevices?.getUserMedia) {
          return Promise.reject(
            new Error(
              "Microphone recording is unavailable in this browser context",
            ),
          );
        }
        return navigator.mediaDevices.getUserMedia(constraints);
      });

    const audioConstraints: MediaTrackConstraints = {
      ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };

    const stream = await getUserMedia({ audio: audioConstraints });
    this.mediaStream = stream;

    const ctx = this.ensureContext();
    if (ctx.state === "suspended") await ctx.resume();

    this.setupMeter(ctx, stream);

    const countInBeats = Math.max(0, Math.floor(options.countInBeats ?? 0));
    if (countInBeats > 0) {
      const bpm = Math.max(40, Math.min(240, options.bpm ?? 100));
      const abortToken = { cancelled: false };
      this.countInAbort = abortToken;
      this.countingIn = true;
      this.countInBeat = countInBeats;
      this.startTicker();
      this.emit();

      const beatMs = (60 / bpm) * 1000;
      for (let beat = countInBeats; beat >= 1; beat -= 1) {
        if (abortToken.cancelled) return;
        this.countInBeat = beat;
        this.emit();
        this.playClick(ctx, beat === countInBeats ? 1000 : 750);
        await sleep(beatMs);
      }
      if (abortToken.cancelled) return;
      this.countingIn = false;
      this.countInBeat = 0;
      this.countInAbort = undefined;
    }

    const isSupported =
      this.deps.isMimeTypeSupported ??
      ((mime: string) =>
        typeof MediaRecorder !== "undefined" &&
        typeof MediaRecorder.isTypeSupported === "function" &&
        MediaRecorder.isTypeSupported(mime));
    const mimeType = selectRecordingMimeType(isSupported);
    this.recordingMimeType = mimeType;
    this.recordedChunks = [];

    const createRecorder =
      this.deps.createMediaRecorder ??
      ((mediaStream: MediaStream, recorderOptions?: MediaRecorderOptions) =>
        new MediaRecorder(mediaStream, recorderOptions));
    const recorder = createRecorder(
      stream,
      mimeType ? { mimeType } : undefined,
    );
    this.mediaRecorder = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        this.recordedChunks.push(event.data);
      }
    };

    const outputLatency = (ctx.outputLatency ?? 0) + (ctx.baseLatency ?? 0);
    this.recordLatencySeconds =
      options.latencyMs !== undefined
        ? options.latencyMs / 1000
        : outputLatency;
    this.recordStartPlayhead = this.currentTime;
    this.recordStartContextTime = ctx.currentTime;
    this.recording = true;

    recorder.start(250);
    if (this.tracks.size > 0) {
      this.playing = true;
      this.restartPlaybackAt(this.recordStartPlayhead);
    }
    this.startTicker();
    this.emit();
  }

  async stopRecording(): Promise<RecordedTake | null> {
    if (this.countingIn) {
      this.cancelRecording();
      return null;
    }
    if (!this.recording || !this.mediaRecorder) return null;

    const recorder = this.mediaRecorder;
    const ctx = this.context;
    const elapsed = ctx
      ? Math.max(0, ctx.currentTime - this.recordStartContextTime)
      : 0;

    const blob = await new Promise<Blob>((resolve) => {
      const finish = () => {
        const mime =
          recorder.mimeType || this.recordingMimeType || "audio/webm";
        resolve(new Blob(this.recordedChunks, { type: mime }));
      };
      if (recorder.state === "inactive") {
        finish();
        return;
      }
      recorder.addEventListener("stop", finish, { once: true });
      recorder.stop();
    });

    const mimeType = blob.type || this.recordingMimeType || "audio/webm";
    const suggestedOffset = clampOffset(
      this.recordStartPlayhead - this.recordLatencySeconds,
    );
    const duration = elapsed;

    this.recording = false;
    this.playing = false;
    this.stopAllNodes();
    this.teardownRecording();
    this.stopTicker();
    this.currentTime = this.recordStartPlayhead;
    this.emit();

    return {
      blob,
      mimeType,
      duration,
      suggestedOffset,
    };
  }

  cancelRecording(): void {
    if (this.countInAbort) {
      this.countInAbort.cancelled = true;
      this.countInAbort = undefined;
    }
    this.countingIn = false;
    this.countInBeat = 0;
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop();
      } catch {
        // Ignore recorder already stopped
      }
    }
    this.recording = false;
    this.playing = false;
    this.stopAllNodes();
    this.teardownRecording();
    this.stopTicker();
    this.emit();
  }

  async previewBlob(blob: Blob): Promise<void> {
    this.stopPreview();
    this.pause();
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") await ctx.resume();
    const raw = await blob.arrayBuffer();
    const buffer = await ctx.decodeAudioData(raw.slice(0));
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    this.previewSource = source;
    this.previewing = true;
    source.onended = () => {
      if (this.previewSource === source) {
        this.previewSource = undefined;
        this.previewing = false;
        this.emit();
      }
    };
    source.start();
    this.emit();
  }

  stopPreview(): void {
    if (!this.previewSource) return;
    const source = this.previewSource;
    this.previewSource = undefined;
    this.previewing = false;
    try {
      source.stop();
    } catch {
      // Ignore already stopped
    }
    source.disconnect();
    this.emit();
  }

  dispose(): void {
    this.cancelRecording();
    this.stopPreview();
    this.stop();
    this.listeners.clear();
    if (this.context) {
      void this.context.close().catch(() => undefined);
      this.context = undefined;
    }
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      this.context = this.deps.createAudioContext
        ? this.deps.createAudioContext()
        : new AudioContext();
    }
    return this.context;
  }

  private totalDuration(): number {
    return computeTotalDuration(
      this.trackOrder
        .map((id) => this.tracks.get(id))
        .filter((entry): entry is LoadedTrack => Boolean(entry))
        .map((entry) => ({
          offset: entry.config.offset,
          duration: entry.duration,
          clips: resolveTrackClips(entry.config, entry.duration),
        })),
    );
  }

  private computePlayhead(): number {
    if (!this.context) return this.currentTime;
    if (this.playing) {
      return Math.max(
        0,
        this.playbackBasePlayhead +
          (this.context.currentTime - this.playbackBaseContextTime),
      );
    }
    if (this.recording) {
      return Math.max(
        0,
        this.recordStartPlayhead +
          (this.context.currentTime - this.recordStartContextTime),
      );
    }
    return this.currentTime;
  }

  private restartPlaybackAt(playhead: number): void {
    const ctx = this.ensureContext();
    this.stopAllNodes();

    const baseContextTime = ctx.currentTime + START_AHEAD_SECONDS;
    this.playbackBaseContextTime = baseContextTime;
    this.playbackBasePlayhead = playhead;
    this.currentTime = playhead;

    const gains = effectiveTrackGains(
      this.trackOrder
        .map((id) => this.tracks.get(id)?.config)
        .filter((config): config is TrackConfig => Boolean(config)),
    );

    for (const id of this.trackOrder) {
      const entry = this.tracks.get(id);
      if (!entry?.buffer) continue;
      const clips = resolveTrackClips(entry.config, entry.buffer.duration);
      const scheduledClips = clips
        .map((clip) => computeClipSchedule(playhead, clip))
        .filter((s): s is NonNullable<typeof s> => s !== null);
      if (scheduledClips.length === 0) continue;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(gains.get(id) ?? 0, baseContextTime);

      let stereoPanner: StereoPannerNode | undefined;
      let hrtfPanner: PannerNode | undefined;
      if (
        this.spatialMode === "hrtf" &&
        typeof ctx.createPanner === "function"
      ) {
        hrtfPanner = ctx.createPanner();
        hrtfPanner.panningModel = "HRTF";
        hrtfPanner.distanceModel = "inverse";
        hrtfPanner.refDistance = 1;
        hrtfPanner.rolloffFactor = 0.5;
        applyHrtfPosition(hrtfPanner, entry.config.pan, baseContextTime);
        gain.connect(hrtfPanner);
        hrtfPanner.connect(ctx.destination);
      } else if (typeof ctx.createStereoPanner === "function") {
        stereoPanner = ctx.createStereoPanner();
        stereoPanner.pan.setValueAtTime(
          clampPan(entry.config.pan),
          baseContextTime,
        );
        gain.connect(stereoPanner);
        stereoPanner.connect(ctx.destination);
      } else {
        gain.connect(ctx.destination);
      }

      const sources: AudioBufferSourceNode[] = [];
      for (const schedule of scheduledClips) {
        const source = ctx.createBufferSource();
        source.buffer = entry.buffer;
        source.connect(gain);
        source.start(
          baseContextTime + schedule.delay,
          schedule.bufferOffset,
          schedule.duration,
        );
        sources.push(source);
      }

      this.activeNodes.set(id, {
        sources,
        gain,
        ...(stereoPanner ? { stereoPanner } : {}),
        ...(hrtfPanner ? { hrtfPanner } : {}),
      });
    }
  }

  private applyMixToActiveNodes(): void {
    if (!this.context || this.activeNodes.size === 0) return;
    const now = this.context.currentTime;
    const gains = effectiveTrackGains(
      this.trackOrder
        .map((id) => this.tracks.get(id)?.config)
        .filter((config): config is TrackConfig => Boolean(config)),
    );
    for (const [id, node] of this.activeNodes.entries()) {
      const entry = this.tracks.get(id);
      if (!entry) continue;
      node.gain.gain.setValueAtTime(gains.get(id) ?? 0, now);
      if (node.hrtfPanner) {
        applyHrtfPosition(node.hrtfPanner, entry.config.pan, now);
      } else if (node.stereoPanner) {
        node.stereoPanner.pan.setValueAtTime(clampPan(entry.config.pan), now);
      }
    }
  }

  private stopAllNodes(): void {
    for (const node of this.activeNodes.values()) {
      this.stopNode(node);
    }
    this.activeNodes.clear();
  }

  private stopNode(node: ActiveTrackNode): void {
    for (const source of node.sources) {
      try {
        source.stop();
      } catch {
        // Node may already have ended
      }
      source.disconnect();
    }
    node.gain.disconnect();
    node.stereoPanner?.disconnect();
    node.hrtfPanner?.disconnect();
  }

  private setupMeter(ctx: AudioContext, stream: MediaStream): void {
    if (typeof ctx.createMediaStreamSource !== "function") return;
    if (typeof ctx.createAnalyser !== "function") return;
    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      this.micSource = source;
      this.analyser = analyser;
    } catch {
      // Meter is optional; recording still works without it
    }
  }

  private readInputLevel(): number {
    if (!this.analyser) return 0;
    const samples = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) {
      const centered = (sample - 128) / 128;
      sum += centered * centered;
    }
    const rms = Math.sqrt(sum / samples.length);
    return Math.min(1, rms * 3);
  }

  private playClick(ctx: AudioContext, frequency: number): void {
    if (typeof ctx.createOscillator !== "function") return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.065);
    } catch {
      // Ignore count-in click errors in minimal environments
    }
  }

  private teardownRecording(): void {
    this.micSource?.disconnect();
    this.micSource = undefined;
    this.analyser = undefined;
    this.inputLevel = 0;
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) track.stop();
      this.mediaStream = undefined;
    }
    this.mediaRecorder = undefined;
    this.recordedChunks = [];
  }

  private startTicker(): void {
    if (this.tickTimer !== undefined) return;
    this.tickTimer = setInterval(() => this.onTick(), TICK_INTERVAL_MS);
  }

  private stopTicker(): void {
    if (this.tickTimer === undefined) return;
    clearInterval(this.tickTimer);
    this.tickTimer = undefined;
  }

  private onTick(): void {
    if (this.recording || this.countingIn) {
      this.inputLevel = this.readInputLevel();
    } else {
      this.inputLevel = 0;
    }

    if (this.playing || this.recording) {
      const playhead = this.computePlayhead();
      if (this.playing && !this.recording) {
        const wrapTo = computeLoopWrap(playhead, this.loop);
        if (wrapTo !== null) {
          this.restartPlaybackAt(wrapTo);
          this.emit();
          return;
        }
        const duration = this.totalDuration();
        if (duration > 0 && playhead >= duration) {
          this.currentTime = duration;
          this.playing = false;
          this.stopAllNodes();
          this.stopTicker();
          this.emit();
          return;
        }
      }
      this.currentTime = playhead;
    }
    this.emit();
  }

  private emit(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
