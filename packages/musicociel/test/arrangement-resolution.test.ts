import { describe, expect, it } from "vitest";
import {
  classifyMusicociel,
  resolveArrangement,
  scanLibrary,
  type ArrangementResolverIO,
  type FileRef,
} from "../src/core/index.js";

function io(files: Record<string, string>): ArrangementResolverIO {
  return {
    async read(library, path) {
      const key = library ? `${library}//${path}` : path;
      const text = files[key] ?? files[path];
      if (text === undefined) throw new Error(`File not found: ${path}`);
      return text;
    },
    async list(library) {
      return Object.keys(files)
        .filter((key) => !key.includes("//") || key.startsWith(`${library}//`))
        .map((key) => key.replace(/^.*\/\//u, ""));
    },
  };
}

function ref(path: string, library = "lib"): FileRef {
  return { library, path };
}

const SONG = "{title: Amazing Grace}\n[G]Amazing grace how sweet the sound\n";

describe("classifyMusicociel", () => {
  it("classifies setlists, arrangements and invalid files by content", () => {
    expect(
      classifyMusicociel(
        "format: musicociel/1\ntype: setlist\ntitle: S\nentries: []\n",
      ),
    ).toBe("setlist");
    expect(classifyMusicociel("format: musicociel/1\ntracks: []\n")).toBe(
      "arrangement",
    );
    expect(classifyMusicociel("format: musicociel/1\ntype: setlist\n")).toBe(
      "unknown",
    );
    expect(classifyMusicociel("not yaml at all: [")).toBe("unknown");
  });
});

describe("resolveArrangement", () => {
  it("resolves an extends leaf reference to the song file content", async () => {
    const files = {
      "arr.musicociel": "format: musicociel/1\nextends: song.cho\n",
      "song.cho": SONG,
    };
    const result = await resolveArrangement(
      ref("arr.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.song.kind).toBe("file");
    if (result.value.song.kind === "file") {
      expect(result.value.song.ref.path).toBe("song.cho");
      expect(result.value.song.content).toBe(SONG);
      expect(result.value.song.implicit).toBe(false);
    }
  });

  it("follows arrangement chains and inherits fields field-by-field", async () => {
    const files = {
      "child.musicociel": [
        "format: musicociel/1",
        "extends: base.musicociel",
        "title: Gospel version",
        "",
      ].join("\n"),
      "base.musicociel": [
        "format: musicociel/1",
        "extends: song.cho",
        "key: G",
        "capo: 2",
        "tracks:",
        "  - id: t1",
        "    name: Piano",
        "    file: audio/t1.opus",
        "",
      ].join("\n"),
      "song.cho": SONG,
    };
    const result = await resolveArrangement(
      ref("child.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.chain).toHaveLength(2);
    expect(result.value.title).toBe("Gospel version");
    expect(result.value.key).toBe("G");
    expect(result.value.capo).toBe(2);
    expect(result.value.effective.tracks).toHaveLength(1);
    expect(result.value.fieldSources.tracks?.path).toBe("base.musicociel");
    expect(result.value.fieldSources.title?.path).toBe("child.musicociel");
    expect(result.value.song.kind).toBe("file");
  });

  it("lets a child inline leadsheet override inherited song content", async () => {
    const files = {
      "child.musicociel": [
        "format: musicociel/1",
        "extends: base.musicociel",
        "leadsheet:",
        "  type: chordpro",
        '  content: "{title: Inline}\\nInline lyrics\\n"',
        "",
      ].join("\n"),
      "base.musicociel": "format: musicociel/1\nextends: song.cho\n",
      "song.cho": SONG,
    };
    const result = await resolveArrangement(
      ref("child.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.song.kind).toBe("inline");
    if (result.value.song.kind === "inline") {
      expect(result.value.song.content).toContain("Inline lyrics");
      expect(result.value.song.owner.path).toBe("child.musicociel");
    }
  });

  it("replaces collection fields as a whole instead of merging", async () => {
    const files = {
      "child.musicociel": [
        "format: musicociel/1",
        "extends: base.musicociel",
        "tracks:",
        "  - id: child-track",
        "    name: Child",
        "    file: audio/c.opus",
        "",
      ].join("\n"),
      "base.musicociel": [
        "format: musicociel/1",
        "extends: song.cho",
        "tracks:",
        "  - id: base-track",
        "    name: Base",
        "    file: audio/b.opus",
        "",
      ].join("\n"),
      "song.cho": SONG,
    };
    const result = await resolveArrangement(
      ref("child.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.effective.tracks?.map((track) => track.id)).toEqual([
      "child-track",
    ]);
  });

  it("rejects cycles", async () => {
    const files = {
      "a.musicociel": "format: musicociel/1\nextends: b.musicociel\n",
      "b.musicociel": "format: musicociel/1\nextends: a.musicociel\n",
    };
    const result = await resolveArrangement(
      ref("a.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("cycle");
  });

  it("rejects chains deeper than three arrangement links", async () => {
    const files = {
      "a.musicociel": "format: musicociel/1\nextends: b.musicociel\n",
      "b.musicociel": "format: musicociel/1\nextends: c.musicociel\n",
      "c.musicociel": "format: musicociel/1\nextends: d.musicociel\n",
      "d.musicociel": "format: musicociel/1\nextends: e.musicociel\n",
      "e.musicociel": "format: musicociel/1\nextends: song.cho\n",
      "song.cho": SONG,
    };
    const deep = await resolveArrangement(
      ref("a.musicociel"),
      undefined,
      io(files),
    );
    expect(deep.ok).toBe(false);
    if (!deep.ok) expect(deep.error.code).toBe("depth-exceeded");
    const shallow = await resolveArrangement(
      ref("c.musicociel"),
      undefined,
      io(files),
    );
    expect(shallow.ok).toBe(true);
  });

  it("reports broken extends references without falling back", async () => {
    const files = {
      "arr.musicociel":
        "format: musicociel/1\nextends: missing.cho\nleadsheet:\n  type: chordpro\n  content: x\n",
    };
    const result = await resolveArrangement(
      ref("arr.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("missing-reference");
    expect(result.error.ref?.path).toBe("missing.cho");
  });

  it("rejects setlists and invalid musicociel targets", async () => {
    const files = {
      "arr.musicociel": "format: musicociel/1\nextends: set.musicociel\n",
      "set.musicociel":
        "format: musicociel/1\ntype: setlist\ntitle: S\nentries: []\n",
    };
    const result = await resolveArrangement(
      ref("arr.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unsupported-target");
  });

  it("falls back to the same-name sibling of the terminal arrangement", async () => {
    const files = {
      "hymns/grace.musicociel": "format: musicociel/1\ntracks: []\n",
      "hymns/grace.cho": SONG,
    };
    const result = await resolveArrangement(
      ref("hymns/grace.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.song.kind).toBe("file");
    if (result.value.song.kind === "file") {
      expect(result.value.song.ref.path).toBe("hymns/grace.cho");
      expect(result.value.song.implicit).toBe(true);
    }
  });

  it("reports ambiguous and missing siblings", async () => {
    const ambiguous = {
      "dir/grace.musicociel": "format: musicociel/1\n",
      "dir/grace.cho": SONG,
      "dir/grace.opensong":
        '<?xml version="1.0"?><song><lyrics>[V1] x</lyrics></song>',
    };
    const result = await resolveArrangement(
      ref("dir/grace.musicociel"),
      undefined,
      io(ambiguous),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("ambiguous-sibling");

    const missing = { "alone.musicociel": "format: musicociel/1\n" };
    const missingResult = await resolveArrangement(
      ref("alone.musicociel"),
      undefined,
      io(missing),
    );
    expect(missingResult.ok).toBe(false);
    if (!missingResult.ok)
      expect(missingResult.error.code).toBe("missing-leadsheet");
  });

  it("resolves lib:// references across libraries", async () => {
    const files = {
      "arr.musicociel":
        "format: musicociel/1\nextends: lib://other/songs/song.cho\n",
      "other//songs/song.cho": SONG,
    };
    const result = await resolveArrangement(
      ref("arr.musicociel"),
      undefined,
      io(files),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.song.kind).toBe("file");
    if (result.value.song.kind === "file") {
      expect(result.value.song.ref).toEqual({
        library: "other",
        path: "songs/song.cho",
      });
    }
  });
});

describe("scanLibrary arrangement entries", () => {
  it("exposes titled arrangements as independent entries with effective metadata", async () => {
    const contents = new Map([
      ["amazing-grace.cho", SONG],
      [
        "gospel.musicociel",
        [
          "format: musicociel/1",
          "extends: amazing-grace.cho",
          "title: Amazing Grace (gospel)",
          "key: A",
          "",
        ].join("\n"),
      ],
      [
        "amazing-grace.musicociel",
        "format: musicociel/1\nextends: amazing-grace.cho\n",
      ],
    ]);
    const scan = await scanLibrary({
      files: [...contents.keys()].map((path) => ({ path })),
      async read(path) {
        return contents.get(path)!;
      },
    });
    expect(scan.arrangements).toEqual([
      {
        path: "gospel.musicociel",
        title: "Amazing Grace (gospel)",
        key: "A",
        songPath: "amazing-grace.cho",
      },
    ]);
    // The untitled arrangement stays grouped under its leadsheet.
    expect(scan.songs[0]?.arrangementPath).toBe("amazing-grace.musicociel");
  });
});
