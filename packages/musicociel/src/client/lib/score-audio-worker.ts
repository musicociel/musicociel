import { scoreRenderingAbortError } from "./score-audio-errors.js";
import { renderMidiPartsToStereo } from "./score-audio-render-core.js";
import { loadSoundfontBytes } from "./soundfont-cache.js";

interface RenderRequest {
  type: "render";
  id: number;
  soundFontUrl: string;
  sampleRate: number;
  midiParts: ArrayBuffer[];
}

interface CancelRequest {
  type: "cancel";
  id: number;
}

type WorkerRequest = RenderRequest | CancelRequest;

const workerScope = globalThis as unknown as {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<WorkerRequest>) => void,
  ): void;
};

const cancelled = new Set<number>();

async function render(request: RenderRequest): Promise<void> {
  try {
    const soundFont = await loadSoundfontBytes(request.soundFontUrl);
    const rendered = await renderMidiPartsToStereo(
      soundFont,
      request.midiParts,
      {
        sampleRate: request.sampleRate,
        shouldCancel: () => cancelled.has(request.id),
      },
    );
    if (cancelled.has(request.id)) {
      throw scoreRenderingAbortError();
    }
    workerScope.postMessage(
      {
        type: "rendered",
        id: request.id,
        sampleRate: rendered.sampleRate,
        channels: rendered.channels.map((channel) => channel.buffer),
        duration: rendered.duration,
        musicalDuration: rendered.musicalDuration,
        partDurations: rendered.partDurations,
      },
      rendered.channels.map((channel) => channel.buffer),
    );
  } catch (cause) {
    workerScope.postMessage(
      {
        type: "error",
        id: request.id,
        error:
          cause instanceof Error
            ? cause.message
            : "Could not render score audio",
        errorName: cause instanceof Error ? cause.name : "Error",
      },
      [],
    );
  } finally {
    cancelled.delete(request.id);
  }
}

workerScope.addEventListener("message", (event) => {
  const message = event.data;
  if (message.type === "cancel") {
    cancelled.add(message.id);
    return;
  }
  if (message.type === "render") void render(message);
});
