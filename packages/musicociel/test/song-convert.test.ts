import "fake-indexeddb/auto";
import { parseSetlist } from "@musicociel/format";
import { describe, expect, it } from "vitest";
import { inlineSetlistSongs } from "../src/client/lib/library-transfer.js";
import {
  contentFormat,
  convertedPath,
  convertSong,
} from "../src/client/lib/song-convert.js";

describe("song conversion", () => {
  it("converts both ways and leaves matching content alone", () => {
    const source = "{title: T}\n[C]la\n";
    expect(convertSong(source, "chordpro").content).toBe(source);
    const xml = convertSong(source, "opensong");
    expect(contentFormat(xml.content)).toBe("opensong");
    expect(convertSong(xml.content, "chordpro").content).toContain("[C]la");
  });

  it("changes the file extension with the format", () => {
    expect(convertedPath("a/b.cho", "opensong")).toBe("a/b.opensong");
    expect(convertedPath("a/b.xml", "chordpro")).toBe("a/b.cho");
    expect(convertedPath("a.d/b", "chordpro")).toBe("a.d/b.cho");
    expect(convertedPath("a/", "opensong")).toBe("a/");
    expect(convertedPath("b.cho", "chordpro")).toBe("b.cho");
    expect(() => convertSong("X:1\nK:C\nC4\n", "abc")).toThrow("not supported");
    expect(convertedPath("b", "abc")).toBe("b.abc");
    expect(convertedPath("b.abc", "abc")).toBe("b.abc");
    expect(() => convertSong("!NoteWorthyComposer(2.751)\n", "nwctxt")).toThrow(
      "not supported",
    );
    expect(convertedPath("b", "nwctxt")).toBe("b.nwctxt");
    expect(convertedPath("b.nwctxt", "nwctxt")).toBe("b.nwctxt");
  });
});

describe("setlist inline export", () => {
  const setlist = `format: musicociel/1
type: setlist
title: Sunday
entries:
  - id: relative
    extends: ../songs/a.cho
    key: D
    comment: twice
  - id: other
    extends: lib://band/b.opensong
    title: Custom
  - id: missing
    extends: gone.cho
  - id: inline
    leadsheet:
      type: chordpro
      content: "{title: Already}"
`;
  const files: Record<string, string> = {
    "home/songs/a.cho": "{title: Song A}\n[C]a\n",
    "band/b.opensong": "<song><title>Song B</title><lyrics> b</lyrics></song>",
  };

  it("embeds referenced songs and keeps unreadable references", async () => {
    const result = await inlineSetlistSongs(
      "home",
      "lists/s.musicociel",
      setlist,
      async (library, path) => {
        const text = files[`${library}/${path}`];
        if (text === undefined) throw new Error("missing");
        return text;
      },
    );

    expect(result.missing).toBe(1);
    expect(parseSetlist(result.text).entries).toEqual([
      {
        id: "relative",
        key: "D",
        comment: "twice",
        title: "Song A",
        leadsheet: { type: "chordpro", content: files["home/songs/a.cho"] },
      },
      {
        id: "other",
        title: "Custom",
        leadsheet: { type: "opensong", content: files["band/b.opensong"] },
      },
      { id: "missing", extends: "gone.cho" },
      {
        id: "inline",
        leadsheet: { type: "chordpro", content: "{title: Already}" },
      },
    ]);
  });
});
