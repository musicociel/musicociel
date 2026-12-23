import { describe, expect, it } from "vitest";
import { scanLibrary } from "../src/core/index.js";

describe("library scanning", () => {
  it("only lists setlists that pass full validation", async () => {
    const contents = new Map([
      [
        "valid.musicociel",
        "format: musicociel/1\ntype: setlist\ntitle: Songs\nentries: []\n",
      ],
      [
        "invalid.musicociel",
        "format: musicociel/1\ntype: setlist\ntitle: Broken\n",
      ],
    ]);
    const scan = await scanLibrary({
      files: [...contents.keys()].map((path) => ({ path })),
      async read(path) {
        return contents.get(path)!;
      },
    });

    expect(scan.setlists).toEqual(["valid.musicociel"]);
  });
});
