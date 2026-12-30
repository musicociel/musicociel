import { describe, expect, it } from "vitest";
import {
  createArrangement,
  defaultArrangementPathForSong,
  defaultAudioPathForTrack,
  isArrangement,
  parseArrangement,
  relativeReference,
  resolveReference,
  updateArrangement,
} from "../src/index.js";

describe("arrangement .musicociel format", () => {
  it("parses and validates arrangements with leadsheet, tracks, clips, and markers", () => {
    const yaml = [
      "# Sunday rehearsal mix",
      "format: musicociel/1",
      "leadsheet: amazing-grace.cho",
      "tracks:",
      "  - id: trk_piano",
      "    name: Piano",
      "    file: audio/amazing-grace-trk_piano.opus",
      "    offset: 0.012",
      "    gain: 1.2",
      "    pan: -0.25",
      "    clips:",
      "      - id: c1",
      "        start: 0.012",
      "        trimStart: 0.5",
      "        duration: 184.2",
      "markers:",
      "  - time: 0",
      "    position:",
      "      section: 0",
      "  - time: 18.4",
      "    position:",
      "      section: 1",
      "",
    ].join("\n");

    expect(isArrangement(yaml)).toBe(true);
    const parsed = parseArrangement(yaml);
    expect(parsed.format).toBe("musicociel/1");
    expect(parsed.leadsheet).toBe("amazing-grace.cho");
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks?.[0]?.clips?.[0]?.duration).toBe(184.2);
    expect(parsed.markers).toHaveLength(2);
  });

  it("rejects setlists and malformed arrangement fields", () => {
    expect(
      isArrangement(
        "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries: []\n",
      ),
    ).toBe(false);
    expect(() =>
      parseArrangement("format: musicociel/1\nleadsheet: /abs/path.cho\n"),
    ).toThrow();
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: a\n    name: A\n    file: x.opus\n  - id: a\n    name: B\n    file: y.opus\n",
      ),
    ).toThrow("Duplicate arrangement track id");
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: a\n    name: A\n    file: x.opus\n    gain: 5\n",
      ),
    ).toThrow("gain");
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: a\n    name: A\n    file: x.opus\n    pan: -2\n",
      ),
    ).toThrow("pan");
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: a\n    name: A\n    file: x.opus\n    solo: yesplease\n",
      ),
    ).toThrow("solo");
    expect(() =>
      parseArrangement(
        "format: musicociel/1\nmarkers:\n  - time: -1\n    position:\n      section: 0\n",
      ),
    ).toThrow("marker");
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: a\n    name: A\n    file: x.opus\n    clips:\n      - id: c1\n        start: 0\n        trimStart: -0.1\n        duration: 1\n",
      ),
    ).toThrow("Invalid arrangement track clip");
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: a\n    name: A\n    file: x.opus\n    clips:\n      - id: c1\n        start: 0\n        trimStart: 0\n        duration: 0\n",
      ),
    ).toThrow("Invalid arrangement track clip");
  });

  it("parses and serializes generated score mixer tracks without files", () => {
    const yaml = createArrangement({
      leadsheet: "amazing-grace.cho",
      tracks: [
        {
          id: "abc-score",
          name: "Score",
          type: "abc-score",
          gain: 0.7,
          pan: 0.25,
          mute: true,
          solo: true,
          offset: 0.5,
        },
      ],
    });
    expect(yaml).toContain("type: abc-score");
    expect(yaml).toContain("mute: true");
    expect(yaml).toContain("solo: true");
    expect(yaml).not.toContain("file:");
    expect(parseArrangement(yaml).tracks?.[0]).toEqual({
      id: "abc-score",
      name: "Score",
      type: "abc-score",
      gain: 0.7,
      pan: 0.25,
      mute: true,
      solo: true,
      offset: 0.5,
    });
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: abc-score\n    name: Score\n    type: abc-score\n    file: audio/x.opus\n",
      ),
    ).toThrow("must not have a file");
    expect(() =>
      parseArrangement(
        "format: musicociel/1\ntracks:\n  - id: a\n    name: A\n",
      ),
    ).toThrow("Invalid arrangement track");
  });

  it("allows negative clip start offsets for latency-compensated tracks", () => {
    const yaml = createArrangement({
      leadsheet: "amazing-grace.cho",
      tracks: [
        {
          id: "trk_rec",
          name: "Take 1",
          file: "audio/amazing-grace-trk_rec.opus",
          offset: -0.08,
          clips: [
            {
              id: "trk_rec",
              start: -0.08,
              trimStart: 0,
              duration: 12.5,
            },
          ],
        },
      ],
    });
    const parsed = parseArrangement(yaml);
    expect(parsed.tracks?.[0]?.offset).toBe(-0.08);
    expect(parsed.tracks?.[0]?.clips?.[0]?.start).toBe(-0.08);
  });

  it("preserves YAML comments and formatting when updating arrangements", () => {
    const initial = [
      "# Band arrangement notes",
      "format: musicociel/1",
      "leadsheet: grace.cho",
      "tracks: []",
      "",
    ].join("\n");

    const updated = updateArrangement(initial, {
      tracks: [
        {
          id: "t1",
          name: "Vocals",
          file: "audio/grace-t1.opus",
          offset: 0,
          gain: 1,
          pan: 0,
        },
      ],
      markers: [
        { time: 12.5, position: { section: 1 } },
        { time: 0, position: { section: 0 } },
      ],
    });

    expect(updated).toContain("# Band arrangement notes");
    expect(updated).toContain("leadsheet: grace.cho");
    const parsed = parseArrangement(updated);
    expect(parsed.tracks).toEqual([
      { id: "t1", name: "Vocals", file: "audio/grace-t1.opus" },
    ]);
    expect(parsed.markers).toEqual([
      { time: 0, position: { section: 0 } },
      { time: 12.5, position: { section: 1 } },
    ]);
  });

  it("creates arrangements and computes companion/audio relative paths", () => {
    const created = createArrangement({
      leadsheet: "amazing-grace.cho",
      tracks: [
        {
          id: "trk1",
          name: "Piano",
          file: "audio/amazing-grace-trk1.opus",
          gain: 0.8,
        },
      ],
    });
    expect(parseArrangement(created).leadsheet).toBe("amazing-grace.cho");

    expect(defaultArrangementPathForSong("amazing-grace.cho")).toBe(
      "amazing-grace.musicociel",
    );
    expect(defaultArrangementPathForSong("hymns/amazing-grace.cho")).toBe(
      "hymns/amazing-grace.musicociel",
    );

    expect(defaultAudioPathForTrack("amazing-grace.cho", "trk1", ".opus")).toBe(
      "audio/amazing-grace-trk1.opus",
    );
    expect(
      defaultAudioPathForTrack("hymns/amazing-grace.cho", "trk1", "mp3"),
    ).toBe("hymns/audio/amazing-grace-trk1.mp3");
    expect(
      defaultAudioPathForTrack(
        "amazing-grace/amazing-grace.cho",
        "trk1",
        "opus",
      ),
    ).toBe("amazing-grace/audio/trk1.opus");
    expect(defaultAudioPathForTrack("--My Song--.cho", "trk1", "opus")).toBe(
      "audio/my-song-trk1.opus",
    );

    const rel = relativeReference(
      "hymns/amazing-grace.musicociel",
      "hymns/audio/amazing-grace-trk1.opus",
    );
    expect(rel).toBe("audio/amazing-grace-trk1.opus");
    expect(resolveReference("hymns/amazing-grace.musicociel", rel)).toBe(
      "hymns/audio/amazing-grace-trk1.opus",
    );
  });
});
