import { describe, expect, it } from "vitest";
import {
  addEntry,
  createSetlist,
  formatLibraryReference,
  InvalidSetlistCapoError,
  isSetlist,
  moveEntry,
  parseLibraryReference,
  parseSetlist,
  removeEntry,
  resolveReference,
  resolveSetlistReference,
  updateEntry,
  updateSetlistTitle,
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
      expect(entry?.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      );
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
    ).toThrow("resolveSetlistReference");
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

  it("supports lib:// cross-library references", () => {
    const crossLib = `format: musicociel/1
type: setlist
title: Mixed
entries:
  - id: remote
    extends: lib://curated/songs/grace.cho
    title: Amazing Grace
`;
    const parsed = parseSetlist(crossLib);
    expect(parsed.entries[0]?.extends).toBe("lib://curated/songs/grace.cho");
    expect(parseLibraryReference("lib://curated/songs/grace.cho")).toEqual({
      library: "curated",
      path: "songs/grace.cho",
    });
    expect(parseLibraryReference("songs/grace.cho")).toBeUndefined();
    expect(formatLibraryReference("curated", "songs/grace.cho")).toBe(
      "lib://curated/songs/grace.cho",
    );
    expect(
      resolveSetlistReference(
        "band",
        "setlists/week.musicociel",
        "lib://curated/songs/grace.cho",
      ),
    ).toEqual({ library: "curated", path: "songs/grace.cho" });
    expect(
      resolveSetlistReference(
        "band",
        "setlists/week.musicociel",
        "../songs/local.cho",
      ),
    ).toEqual({ library: "band", path: "songs/local.cho" });
    expect(() => parseLibraryReference("lib:///songs/a.cho")).toThrow();
    expect(() => parseLibraryReference("lib://../songs/a.cho")).toThrow();
    expect(() =>
      parseLibraryReference("lib://curated/../../etc/passwd"),
    ).toThrow();
    expect(() => parseLibraryReference("lib://curated/.git/config")).toThrow();
  });

  it("supports inline leadsheet entries and title/setlist creation", () => {
    const created = createSetlist({
      title: "Sunday Service",
      entries: [
        {
          id: "inline-1",
          title: "Closing Prayer",
          leadsheet: {
            type: "chordpro",
            content: "{title: Closing Prayer}\n[G]Amen",
          },
          key: "G",
          comment: "Softly",
        },
      ],
    });
    const parsed = parseSetlist(created);
    expect(parsed.title).toBe("Sunday Service");
    expect(parsed.entries[0]).toEqual({
      id: "inline-1",
      title: "Closing Prayer",
      leadsheet: {
        type: "chordpro",
        content: "{title: Closing Prayer}\n[G]Amen",
      },
      key: "G",
      comment: "Softly",
    });

    expect(
      parseSetlist(`format: musicociel/1
type: setlist
title: Notation inline
entries:
  - id: notation
    leadsheet:
      type: nwctxt
      content: nwctxt
`).entries[0]?.leadsheet?.type,
    ).toBe("nwctxt");

    const renamed = updateSetlistTitle(created, "Evening Service");
    expect(parseSetlist(renamed).title).toBe("Evening Service");

    const edited = updateEntry(renamed, "inline-1", {
      leadsheet: { type: "chordpro", content: "{title: Closing}\n[C]Amen" },
    });
    expect(parseSetlist(edited).entries[0]?.leadsheet?.content).toContain(
      "[C]Amen",
    );

    expect(() =>
      parseSetlist(`format: musicociel/1
type: setlist
title: Invalid
entries:
  - id: empty
    title: Missing both
`),
    ).toThrow("extends or leadsheet");

    expect(() =>
      parseSetlist(`format: musicociel/1
type: setlist
title: Invalid inline
entries:
  - id: bad
    leadsheet:
      type: pdf
      content: nope
`),
    ).toThrow("Invalid inline setlist leadsheet");
  });
});
