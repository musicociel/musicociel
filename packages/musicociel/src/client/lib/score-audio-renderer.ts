import soundFontUrl from "generaluser/GeneralUser.sf2?url";
import { scoreRenderingAbortError } from "./score-audio-errors.js";
import type { PositionedMidiPart } from "./score-audio-render-core.js";

export const scoreAudioRendererKey = soundFontUrl;

export interface RenderedScoreAudioData {
  sampleRate: number;
  channels: Float32Array<ArrayBuffer>[];
  duration: number;
  musicalDuration: number;
  partDurations: number[];
}

interface WorkerRenderedMessage {
  type: "rendered";
  id: number;
  sampleRate: number;
  channels: ArrayBuffer[];
  duration: number;
  musicalDuration: number;
  partDurations: number[];
}

interface WorkerErrorMessage {
  type: "error";
  id: number;
  error: string;
  errorName?: string;
}

type WorkerResponse = WorkerRenderedMessage | WorkerErrorMessage;

interface PendingRender {
  resolve: (value: RenderedScoreAudioData) => void;
  reject: (error: Error) => void;
}

let worker: Worker | undefined;
let nextRenderId = 1;
const pendingRenders = new Map<number, PendingRender>();

function copyToArrayBuffer(part: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (part instanceof ArrayBuffer) return part.slice(0);
  return part.buffer.slice(
    part.byteOffset,
    part.byteOffset + part.byteLength,
  ) as ArrayBuffer;
}

interface WorkerMidiPart {
  midi: ArrayBuffer;
  offsetSeconds: number;
}

function getWorker(): Worker {
  if (worker) return worker;
  if (typeof Worker === "undefined") {
    throw new Error("Web Workers are unavailable in this browser");
  }
  const instance = new Worker(
    new URL("./score-audio-worker.ts", import.meta.url),
    { type: "module" },
  );
  instance.addEventListener(
    "message",
    (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      const pending = pendingRenders.get(message.id);
      if (!pending) return;
      pendingRenders.delete(message.id);
      if (message.type === "error") {
        const error = new Error(message.error);
        error.name = message.errorName || "Error";
        pending.reject(error);
        return;
      }
      pending.resolve({
        sampleRate: message.sampleRate,
        channels: message.channels.map((channel) => new Float32Array(channel)),
        duration: message.duration,
        musicalDuration: message.musicalDuration,
        partDurations: message.partDurations,
      });
    },
  );
  instance.addEventListener("error", () => {
    for (const pending of pendingRenders.values()) {
      pending.reject(new Error("Score audio worker failed"));
    }
    pendingRenders.clear();
    worker?.terminate();
    worker = undefined;
  });
  worker = instance;
  return instance;
}

export function renderScoreAudio(
  midiParts: readonly PositionedMidiPart[],
  options: { sampleRate?: number; signal?: AbortSignal } = {},
): Promise<RenderedScoreAudioData> {
  if (options.signal?.aborted)
    return Promise.reject(scoreRenderingAbortError());
  const id = nextRenderId;
  nextRenderId += 1;
  const parts: WorkerMidiPart[] = midiParts.map((part) => ({
    midi: copyToArrayBuffer(part.midi),
    offsetSeconds: part.offsetSeconds ?? 0,
  }));

  return new Promise<RenderedScoreAudioData>((resolve, reject) => {
    let instance: Worker;
    try {
      instance = getWorker();
    } catch (cause) {
      reject(cause instanceof Error ? cause : new Error(String(cause)));
      return;
    }

    const abort = () => {
      if (!pendingRenders.delete(id)) return;
      instance.postMessage({ type: "cancel", id });
      reject(scoreRenderingAbortError());
    };
    pendingRenders.set(id, { resolve, reject });
    options.signal?.addEventListener("abort", abort, { once: true });
    instance.postMessage(
      {
        type: "render",
        id,
        soundFontUrl,
        sampleRate: options.sampleRate ?? 32_000,
        midiParts: parts,
      },
      parts.map((part) => part.midi),
    );
  });
}
