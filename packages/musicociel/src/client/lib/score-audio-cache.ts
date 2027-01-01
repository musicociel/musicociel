import { sha256 } from "@musicociel/publication/client";
import type { PositionedMidiPart } from "./score-audio-render-core.js";
import type { RenderedScoreAudioData } from "./score-audio-renderer.js";

const databaseName = "musicociel-score-audio";
const storeName = "voices";
const formatVersion = 1;
const memoryByteBudget = 64 * 1024 * 1024;
const persistentByteBudget = 256 * 1024 * 1024;

interface EncodedScoreAudio {
  sampleRate: number;
  duration: number;
  musicalDuration: number;
  partDurations: number[];
  channelCount: number;
  frameCount: number;
  bytes: ArrayBuffer;
}

interface StoredScoreAudio {
  key: string;
  blob: Blob;
  sampleRate: number;
  duration: number;
  musicalDuration: number;
  partDurations: number[];
  channelCount: number;
  frameCount: number;
  size: number;
  createdAt: number;
  lastUsed: number;
}

interface MemoryEntry {
  encoded: EncodedScoreAudio;
  lastUsed: number;
}

const memoryEntries = new Map<string, MemoryEntry>();
let databasePromise: Promise<IDBDatabase | undefined> | undefined;

function now(): number {
  return Date.now();
}

function encodedSize(encoded: EncodedScoreAudio): number {
  return encoded.bytes.byteLength;
}

function pruneMemory(): void {
  let total = 0;
  for (const entry of memoryEntries.values())
    total += encodedSize(entry.encoded);
  if (total <= memoryByteBudget) return;
  const entries = [...memoryEntries.entries()].sort(
    (left, right) => left[1].lastUsed - right[1].lastUsed,
  );
  for (const [key, entry] of entries) {
    if (total <= memoryByteBudget) break;
    memoryEntries.delete(key);
    total -= encodedSize(entry.encoded);
  }
}

function readMemory(key: string): EncodedScoreAudio | undefined {
  const entry = memoryEntries.get(key);
  if (!entry) return undefined;
  entry.lastUsed = now();
  memoryEntries.delete(key);
  memoryEntries.set(key, entry);
  return entry.encoded;
}

function writeMemory(key: string, encoded: EncodedScoreAudio): void {
  memoryEntries.delete(key);
  memoryEntries.set(key, { encoded, lastUsed: now() });
  pruneMemory();
}

export function encodeScoreAudio(
  audio: RenderedScoreAudioData,
): EncodedScoreAudio {
  const channelCount = audio.channels.length;
  const frameCount = audio.channels[0]?.length ?? 0;
  if (!channelCount || !frameCount)
    throw new Error("Generated score audio is empty");
  if (audio.channels.some((channel) => channel.length !== frameCount)) {
    throw new Error("Generated score audio channels differ in length");
  }
  const bytes = new ArrayBuffer(frameCount * channelCount * 2);
  const view = new DataView(bytes);
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < channelCount; channel += 1) {
      const sample = audio.channels[channel]![frame] ?? 0;
      const integer = Math.max(
        -32768,
        Math.min(32767, Math.round(sample * 32767)),
      );
      view.setInt16((frame * channelCount + channel) * 2, integer, true);
    }
  }
  return {
    sampleRate: audio.sampleRate,
    duration: audio.duration,
    musicalDuration: audio.musicalDuration,
    partDurations: [...audio.partDurations],
    channelCount,
    frameCount,
    bytes,
  };
}

export function decodeScoreAudio(
  encoded: EncodedScoreAudio,
): RenderedScoreAudioData {
  const channels = Array.from(
    { length: encoded.channelCount },
    () => new Float32Array(encoded.frameCount),
  );
  const view = new DataView(encoded.bytes);
  for (let frame = 0; frame < encoded.frameCount; frame += 1) {
    for (let channel = 0; channel < encoded.channelCount; channel += 1) {
      const integer = view.getInt16(
        (frame * encoded.channelCount + channel) * 2,
        true,
      );
      channels[channel]![frame] = integer / 32768;
    }
  }
  return {
    sampleRate: encoded.sampleRate,
    channels,
    duration: encoded.duration,
    musicalDuration: encoded.musicalDuration,
    partDurations: [...encoded.partDurations],
  };
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve(), { once: true });
    transaction.addEventListener(
      "abort",
      () =>
        reject(transaction.error ?? new Error("IndexedDB transaction aborted")),
      { once: true },
    );
  });
}

function openDatabase(): Promise<IDBDatabase | undefined> {
  databasePromise ??= new Promise((resolve) => {
    if (!globalThis.indexedDB) {
      resolve(undefined);
      return;
    }
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
  });
  return databasePromise;
}

async function prunePersistent(database: IDBDatabase): Promise<void> {
  try {
    const transaction = database.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    const entries = (await requestResult(store.getAll())) as StoredScoreAudio[];
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total > persistentByteBudget) {
      entries.sort((left, right) => left.lastUsed - right.lastUsed);
      for (const entry of entries) {
        if (total <= persistentByteBudget) break;
        store.delete(entry.key);
        total -= entry.size;
      }
    }
    await transactionComplete(transaction);
  } catch {
    // Cache eviction is best-effort.
  }
}

async function deletePersistent(key: string): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  try {
    const transaction = database.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).delete(key);
    await transactionComplete(transaction);
  } catch {
    // Cache cleanup is best-effort.
  }
}

function touchPersistent(stored: StoredScoreAudio): void {
  void openDatabase().then(async (database) => {
    if (!database) return;
    try {
      const transaction = database.transaction(storeName, "readwrite");
      transaction.objectStore(storeName).put({
        ...stored,
        lastUsed: now(),
      });
      await transactionComplete(transaction);
    } catch {
      // Usage statistics are best-effort.
    }
  });
}

async function readPersistent(
  key: string,
): Promise<EncodedScoreAudio | undefined> {
  const database = await openDatabase();
  if (!database) return undefined;
  try {
    const transaction = database.transaction(storeName, "readonly");
    const completion = transactionComplete(transaction);
    const stored = (await requestResult(
      transaction.objectStore(storeName).get(key),
    )) as StoredScoreAudio | undefined;
    await completion;
    if (!stored) return undefined;
    const expectedBytes = stored.frameCount * stored.channelCount * 2;
    if (
      !Number.isInteger(stored.frameCount) ||
      !Number.isInteger(stored.channelCount) ||
      stored.frameCount <= 0 ||
      stored.channelCount <= 0 ||
      stored.blob.size !== expectedBytes
    ) {
      await deletePersistent(key);
      return undefined;
    }
    const bytes = await stored.blob.arrayBuffer();
    touchPersistent(stored);
    return {
      sampleRate: stored.sampleRate,
      duration: stored.duration,
      musicalDuration: stored.musicalDuration,
      partDurations: [...stored.partDurations],
      channelCount: stored.channelCount,
      frameCount: stored.frameCount,
      bytes,
    };
  } catch {
    return undefined;
  }
}

async function writePersistent(
  key: string,
  encoded: EncodedScoreAudio,
): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  try {
    const transaction = database.transaction(storeName, "readwrite");
    const stored: StoredScoreAudio = {
      key,
      blob: new Blob([encoded.bytes]),
      sampleRate: encoded.sampleRate,
      duration: encoded.duration,
      musicalDuration: encoded.musicalDuration,
      partDurations: [...encoded.partDurations],
      channelCount: encoded.channelCount,
      frameCount: encoded.frameCount,
      size: encoded.bytes.byteLength,
      createdAt: now(),
      lastUsed: now(),
    };
    transaction.objectStore(storeName).put(stored);
    await transactionComplete(transaction);
    await prunePersistent(database);
  } catch {
    // Persistent caching is optional; memory/network rendering remains usable.
  }
}

function midiBytes(midi: Uint8Array | ArrayBuffer): Uint8Array {
  return midi instanceof Uint8Array ? midi : new Uint8Array(midi);
}

export function scoreAudioCacheKey(
  midiParts: readonly PositionedMidiPart[],
  options: { sampleRate: number; rendererKey: string },
): string {
  const partsDigest = midiParts
    .map((part) => `${sha256(midiBytes(part.midi))}:${part.offsetSeconds ?? 0}`)
    .join("\n");
  return sha256(
    new TextEncoder().encode(
      [
        `score-audio-v${formatVersion}`,
        options.rendererKey,
        String(options.sampleRate),
        partsDigest,
      ].join("\n"),
    ),
  );
}

export async function getCachedScoreAudio(
  key: string,
): Promise<RenderedScoreAudioData | undefined> {
  const memory = readMemory(key);
  if (memory) return decodeScoreAudio(memory);
  const persistent = await readPersistent(key);
  if (!persistent) return undefined;
  writeMemory(key, persistent);
  return decodeScoreAudio(persistent);
}

export async function cacheScoreAudio(
  key: string,
  audio: RenderedScoreAudioData,
): Promise<void> {
  const encoded = encodeScoreAudio(audio);
  writeMemory(key, encoded);
  await writePersistent(key, encoded);
}

export function clearScoreAudioMemoryCache(): void {
  memoryEntries.clear();
}
