import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";

function soundfontBytes(): ArrayBuffer {
  const bytes = new Uint8Array(16);
  bytes.set([82, 73, 70, 70], 0); // RIFF
  bytes.set([115, 102, 98, 107], 8); // sfbk
  return bytes.buffer;
}

async function importCache() {
  vi.resetModules();
  return import("../src/client/lib/soundfont-cache.js");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("soundfont cache", () => {
  it("deduplicates loads and reuses valid IndexedDB bytes across module instances", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => soundfontBytes(),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await importCache();
    await first.loadSoundfontBytes("/fonts/test.sf2");
    await first.loadSoundfontBytes("/fonts/test.sf2");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("musicociel-soundfonts", 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const stored = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction("soundfonts", "readonly");
      const request = transaction
        .objectStore("soundfonts")
        .get("/fonts/test.sf2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    expect((stored as { blob?: unknown }).blob).toBeInstanceOf(Blob);

    const second = await importCache();
    await second.loadSoundfontBytes("/fonts/test.sf2");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("evicts obsolete soundfont versions when caching a new asset URL", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => soundfontBytes(),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await importCache();
    await first.loadSoundfontBytes("/fonts/old.sf2");
    await first.loadSoundfontBytes("/fonts/new.sf2");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const second = await importCache();
    await second.loadSoundfontBytes("/fonts/old.sf2");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid soundfont bytes", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    }));
    vi.stubGlobal("fetch", fetchMock);

    const cache = await importCache();
    await expect(cache.loadSoundfontBytes("/fonts/bad.sf2")).rejects.toThrow(
      "Soundfont file is invalid",
    );
  });
});
