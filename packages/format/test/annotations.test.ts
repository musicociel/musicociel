import { describe, expect, it } from "vitest";
import {
  createNotesArrangement,
  parseArrangement,
  removeAnnotation,
  upsertAnnotation,
  type Annotation,
} from "../src/index.js";

const note: Annotation = {
  id: "n1",
  type: "chord",
  chord: "Em7",
  replaces: "G",
  baseKey: "G",
  created: "2026-01-01T00:00:00.000Z",
  updated: "2026-01-01T00:00:00.000Z",
  anchor: {
    commit: "abc",
    position: { section: 1, line: 2 },
    label: "Verse 2",
    quote: { exact: "grace", prefix: "Amazing ", suffix: "! how" },
  },
};

describe("annotations", () => {
  it("adds, replaces and removes annotations, keeping the YAML readable", () => {
    const empty = createNotesArrangement("lib://band/song.cho");
    expect(parseArrangement(empty)).toMatchObject({
      extends: "lib://band/song.cho",
      annotations: [],
    });
    const added = upsertAnnotation(empty, note);
    expect(added).toContain("\n  - id: n1\n");
    expect(parseArrangement(added).annotations).toEqual([note]);
    const changed = upsertAnnotation(added, { ...note, chord: "Am" });
    expect(parseArrangement(changed).annotations).toEqual([
      { ...note, chord: "Am" },
    ]);
    expect(
      parseArrangement(removeAnnotation(changed, "n1")).annotations,
    ).toEqual([]);
  });

  it.each([
    { ...note, type: "drawing" },
    { ...note, chord: undefined },
    { ...note, anchor: { position: { section: -1, line: 0 } } },
    { ...note, id: "" },
  ])("rejects an invalid annotation %#", (invalid) => {
    expect(() =>
      upsertAnnotation(createNotesArrangement(), invalid as never),
    ).toThrow("Invalid arrangement annotation");
  });
});
