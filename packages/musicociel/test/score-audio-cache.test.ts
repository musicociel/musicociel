import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  cacheScoreAudio,
  decodeScoreAudio,
  encodeScoreAudio,
  getCachedScoreAudio,
  scoreAudioCacheKey,
} from "../src/client/lib/score-audio-cache.js";

function audio(values: number[]) {
  return {
    sampleRate: 32_000,
    channels: [new Float32Array(values)],
    duration: values.length / 32_000,
    musicalDuration: values.length / 32_000,
    partDurations: [values.length / 32_000],
  };
}

function parts(bytes: number[], offsetSeconds = 0) {
  return [{ midi: new Uint8Array(bytes), offsetSeconds }];
}

describe("score audio cache", () => {
  it("keeps keys stable and invalidates audio-affecting input", () => {
    const options = { sampleRate: 32_000, rendererKey: "soundfont-v1" };
    const key = scoreAudioCacheKey(parts([1, 2, 3], 0.5), options);
    expect(scoreAudioCacheKey(parts([1, 2, 3], 0.5), options)).toBe(key);
    expect(scoreAudioCacheKey(parts([1, 2, 4], 0.5), options)).not.toBe(key);
    expect(scoreAudioCacheKey(parts([1, 2, 3], 0.75), options)).not.toBe(key);
    expect(
      scoreAudioCacheKey(parts([1, 2, 3], 0.5), {
        ...options,
        sampleRate: 48_000,
      }),
    ).not.toBe(key);
    expect(
      scoreAudioCacheKey(parts([1, 2, 3], 0.5), {
        ...options,
        rendererKey: "soundfont-v2",
      }),
    ).not.toBe(key);
  });

  it("round-trips float audio through compact PCM16 encoding", () => {
    const source = audio([-1, -0.5, 0, 0.5, 1]);
    const decoded = decodeScoreAudio(encodeScoreAudio(source));
    expect(decoded.sampleRate).toBe(source.sampleRate);
    expect(decoded.channels).toHaveLength(1);
    expect([...decoded.channels[0]!]).toEqual([
      expect.closeTo(-1, 4),
      expect.closeTo(-0.5, 4),
      0,
      expect.closeTo(0.5, 4),
      expect.closeTo(1, 4),
    ]);
  });

  it("stores and reloads rendered audio through the persistent cache", async () => {
    const key = `test-${Math.random().toString(36).slice(2)}`;
    const source = audio([0.1, -0.2, 0.3, -0.4]);
    await cacheScoreAudio(key, source);
    const cached = await getCachedScoreAudio(key);
    expect(cached?.sampleRate).toBe(32_000);
    expect(cached?.channels[0]?.length).toBe(4);
    expect(cached?.channels[0]?.[2]).toBeCloseTo(0.3, 4);
  });

  it("drops corrupt persistent entries instead of failing playback", async () => {
    const key = `corrupt-${Math.random().toString(36).slice(2)}`;
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("musicociel-score-audio", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("voices", "readwrite");
      transaction.objectStore("voices").put({
        key,
        blob: new Blob([new Uint8Array(2)]),
        sampleRate: 32_000,
        duration: 1,
        musicalDuration: 1,
        partDurations: [1],
        channelCount: 1,
        frameCount: 100,
        size: 2,
        createdAt: Date.now(),
        lastUsed: Date.now(),
      });
      transaction.addEventListener("complete", () => resolve(), {
        once: true,
      });
      transaction.addEventListener("abort", () => reject(transaction.error), {
        once: true,
      });
    });
    database.close();

    await expect(getCachedScoreAudio(key)).resolves.toBeUndefined();
    await cacheScoreAudio(key, audio([0.25, -0.25]));
    await expect(getCachedScoreAudio(key)).resolves.toMatchObject({
      sampleRate: 32_000,
    });
  });

  it("rejects empty or inconsistent audio instead of caching it", async () => {
    expect(() =>
      encodeScoreAudio({
        sampleRate: 32_000,
        channels: [new Float32Array(0)],
        duration: 0,
        musicalDuration: 0,
        partDurations: [],
      }),
    ).toThrow("empty");
    expect(() =>
      encodeScoreAudio({
        sampleRate: 32_000,
        channels: [new Float32Array(2), new Float32Array(3)],
        duration: 1,
        musicalDuration: 1,
        partDurations: [],
      }),
    ).toThrow("differ in length");
  });
});
