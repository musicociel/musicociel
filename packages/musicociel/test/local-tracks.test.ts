import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { LocalTrackStore } from "../src/client/lib/local-tracks.js";

describe("LocalTrackStore", () => {
  it("persists tracks, audio blobs, mix updates, markers, and latency per song", async () => {
    const dbName = `musicociel-local-tracks-test-${Date.now()}-${Math.random()}`;
    const store = new LocalTrackStore(dbName);
    try {
      expect(await store.loadSong("main", "grace.cho")).toEqual({
        tracks: [],
        generatedTracks: [],
        markers: [],
        latencyMs: undefined,
        spatialMode: "stereo",
      });

      const blob1 = new Blob([new Uint8Array([10, 20, 30, 40])], {
        type: "audio/wav",
      });
      const arrayBufferSpy = vi.spyOn(blob1, "arrayBuffer");
      await store.addTrack(
        "main",
        "grace.cho",
        {
          id: "t1",
          name: "Piano",
          gain: 0.85,
          pan: -0.2,
          mute: false,
          solo: false,
          offset: 0,
        },
        blob1,
      );
      expect(arrayBufferSpy).not.toHaveBeenCalled();

      await store.updateTrack("main", "grace.cho", "t1", {
        name: "Grand Piano",
        gain: 1.1,
        mute: true,
        offset: -0.045,
        clips: [
          { id: "c1", start: 0.5, trimStart: 0.25, duration: 2.0 },
          { id: "c2", start: 3.0, trimStart: 2.5, duration: 1.5 },
        ],
      });

      await store.saveMarkers("main", "grace.cho", [
        { time: 14.5, position: { section: 1 } },
        { time: 0, position: { section: 0 } },
      ]);
      await store.saveSpatialMode("main", "grace.cho", "hrtf");
      await store.saveGeneratedTracks("main", "grace.cho", [
        {
          id: "abc-score-voice-1",
          name: "Soprano",
          gain: 0.5,
          pan: 0.25,
          mute: true,
          solo: false,
          offset: 0,
          generated: "abc-score",
        },
        {
          id: "abc-score-voice-2",
          name: "Alto",
          gain: 0.8,
          pan: -0.4,
          mute: false,
          solo: true,
          offset: 0,
          generated: "abc-score",
        },
      ]);
      await store.saveLatencyMs("main", "grace.cho", 42);

      const loaded = await store.loadSong("main", "grace.cho");
      expect(loaded.tracks).toHaveLength(1);
      expect(loaded.tracks[0]?.config).toEqual({
        id: "t1",
        name: "Grand Piano",
        gain: 1.1,
        pan: -0.2,
        mute: true,
        solo: false,
        offset: 0.5,
        clips: [
          { id: "c1", start: 0.5, trimStart: 0.25, duration: 2.0 },
          { id: "c2", start: 3.0, trimStart: 2.5, duration: 1.5 },
        ],
      });
      expect(loaded.generatedTracks).toEqual([
        {
          id: "abc-score-voice-1",
          name: "Soprano",
          gain: 0.5,
          pan: 0.25,
          mute: true,
          solo: false,
          offset: 0,
          generated: "abc-score",
        },
        {
          id: "abc-score-voice-2",
          name: "Alto",
          gain: 0.8,
          pan: -0.4,
          mute: false,
          solo: true,
          offset: 0,
          generated: "abc-score",
        },
      ]);
      expect(loaded.tracks[0]?.mimeType).toBe("audio/wav");
      expect(
        Array.from(new Uint8Array(await loaded.tracks[0]!.blob.arrayBuffer())),
      ).toEqual([10, 20, 30, 40]);
      expect(loaded.markers).toEqual([
        { time: 0, position: { section: 0 } },
        { time: 14.5, position: { section: 1 } },
      ]);
      expect(loaded.latencyMs).toBe(42);
      expect(loaded.spatialMode).toBe("hrtf");

      // Songs are isolated from each other
      expect((await store.loadSong("main", "other.cho")).tracks).toHaveLength(
        0,
      );

      await store.deleteTrack("main", "grace.cho", "t1");
      expect((await store.loadSong("main", "grace.cho")).tracks).toHaveLength(
        0,
      );

      await store.clearSong("main", "grace.cho");
      expect(await store.loadSong("main", "grace.cho")).toEqual({
        tracks: [],
        generatedTracks: [],
        markers: [],
        latencyMs: undefined,
        spatialMode: "stereo",
      });
    } finally {
      await store.close();
    }
  });
});
