import { describe, expect, it } from "vitest";
import { edit, parse, PlainYamlError, stringify } from "../src/index.js";

describe("plain YAML", () => {
  it("parses core values and rejects anchors with source location", () => {
    expect(parse("title: Song\ncount: 4\n")).toEqual({
      title: "Song",
      count: 4,
    });
    try {
      parse("title: &name Song\n");
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(PlainYamlError);
      expect((error as PlainYamlError).line).toBe(1);
      expect((error as Error).message).toContain("anchors");
    }
  });

  it.each([
    "value: &name Song\n",
    "first: &name Song\nsecond: *name\n",
    "value: !custom Song\n",
  ])("rejects YAML anchors, aliases and custom tags", (source) => {
    expect(() => parse(source)).toThrow(PlainYamlError);
  });

  it("preserves comments, key order and scalar style on document edits", () => {
    const source = "# title\nformat: musicociel/1\ntype: setlist\n";
    const result = edit(source, (doc) => doc.set("title", "Songs"));
    expect(result).toContain("# title");
    expect(result.indexOf("format:")).toBeLessThan(result.indexOf("type:"));
    expect(result).toContain("title: Songs");
  });

  it("quotes numeric-looking strings", () => {
    expect(stringify({ ccli: "22025" })).toContain('"22025"');
  });

  it("serializes shared objects without aliases", () => {
    const shared = { title: "Song" };
    const source = stringify({ first: shared, second: shared });

    expect(parse(source)).toEqual({
      first: { title: "Song" },
      second: { title: "Song" },
    });
  });

  it("validates values with validation functions and parser objects", () => {
    const validateTitle = (value: unknown) => {
      if (
        typeof value !== "object" ||
        value === null ||
        typeof (value as { title?: unknown }).title !== "string"
      )
        throw new Error("schema validation failed");
      return value as { title: string };
    };
    expect(parse('title: "Song"\n', validateTitle)).toEqual({
      title: "Song",
    });
    expect(() => parse("title: 7\n", validateTitle)).toThrow(
      "schema validation failed",
    );
    expect(
      parse("title: Song\n", {
        parse: validateTitle,
      }),
    ).toEqual({ title: "Song" });
  });

  it("rejects unsupported schema values", () => {
    expect(() => parse("title: Song\n", false as never)).toThrow(
      "validation function",
    );
  });
});
