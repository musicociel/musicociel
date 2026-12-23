import { describe, expect, it } from "vitest";
import {
  addEntry,
  InvalidSetlistCapoError,
  isSetlist,
  moveEntry,
  parseSetlist,
  removeEntry,
  resolveReference,
  updateEntry,
} from "../src/index.js";

const source = `# service
format: musicociel/1
type: setlist
title: Service
entries:
  # opening
  - id: one
    extends: songs/one.cho
    key: G
  - id: two
    extends: songs/two.cho
`;

describe("setlist format", () => {
  it("parses and identifies setlists", () => {
    expect(isSetlist(source)).toBe(true);
    expect(parseSetlist(source).entries).toHaveLength(2);
  });

  it("accepts only integer capos from -11 through 11", () => {
    const sourceForCapo = (capo: number) => `format: musicociel/1
type: setlist
title: Capo
entries:
  - id: song
    extends: songs/song.cho
    capo: ${capo}
`;

    expect(parseSetlist(sourceForCapo(-11)).entries[0]?.capo).toBe(-11);
    expect(parseSetlist(sourceForCapo(11)).entries[0]?.capo).toBe(11);
    for (const capo of [-12, 12, 1.5]) {
      const parse = () => parseSetlist(sourceForCapo(capo));
      expect(parse).toThrow(InvalidSetlistCapoError);
      expect(parse).toThrow("Setlist capo must be an integer from -11 to 11");
    }
  });

  it("edits entries with comments retained", () => {
    const added = addEntry(source, { extends: "songs/three.cho" });
    expect(added).toContain("# opening");
    const moved = moveEntry(added, "two", 0);
    expect(parseSetlist(moved).entries[0]?.id).toBe("two");
    const updated = updateEntry(moved, "one", { key: "A" });
    expect(
      parseSetlist(updated).entries.find((entry) => entry.id === "one")?.key,
    ).toBe("A");
    expect(parseSetlist(removeEntry(updated, "two")).entries).toHaveLength(2);
  });

  it.each([undefined, "", " \t "])(
    "generates an id when the added entry id is blank (%s)",
    (id) => {
      const added = addEntry(source, {
        id,
        extends: "songs/three.cho",
      });
      const entry = parseSetlist(added).entries[2];

      expect(entry?.extends).toBe("songs/three.cho");
      expect(entry?.id).toBeTruthy();
      expect(entry?.id).not.toBe("one");
      expect(entry?.id).not.toBe("two");
    },
  );

  it("resolves only in-repository relative references", () => {
    expect(resolveReference("setlists/week.musicociel", "../songs/a.cho")).toBe(
      "songs/a.cho",
    );
    expect(() =>
      resolveReference("setlists/week.musicociel", "../../../etc/passwd"),
    ).toThrow("escapes");
    expect(() =>
      resolveReference("setlists/week.musicociel", "lib://songs/a.cho"),
    ).toThrow("not supported in v0.1");
    expect(() =>
      resolveReference("setlists/week.musicociel", "https://example/a.cho"),
    ).toThrow("Only relative repository paths are supported");
    expect(() =>
      resolveReference("setlists/week.musicociel", "C:/outside.cho"),
    ).toThrow("Only relative repository paths are supported");
    expect(() =>
      resolveReference("setlists/week.musicociel", "../.GIT/config"),
    ).toThrow("not allowed");
    expect(() =>
      resolveReference("setlists/week.musicociel", "../a/.Git/x"),
    ).toThrow("not allowed");
    expect(() =>
      addEntry(source, { id: "one", extends: "songs/duplicate.cho" }),
    ).toThrow("already exists");
  });

  it("accepts drive-relative and Git-special server-published filenames", () => {
    const references = `format: musicociel/1
type: setlist
title: Published filenames
entries:
  - id: drive-relative
    extends: "D: Morning.cho"
  - id: pathspec
    extends: ":(rehearsal).cho"
`;
    expect(
      parseSetlist(references).entries.map(({ extends: path }) => path),
    ).toEqual(["D: Morning.cho", ":(rehearsal).cho"]);
    expect(resolveReference("setlists/week.musicociel", "D: Morning.cho")).toBe(
      "setlists/D: Morning.cho",
    );
    expect(
      resolveReference("setlists/week.musicociel", ":(rehearsal).cho"),
    ).toBe("setlists/:(rehearsal).cho");
  });
});
