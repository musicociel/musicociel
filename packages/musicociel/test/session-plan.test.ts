import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { LOCAL_SONG_COMMIT } from "../src/client/lib/local-sessions.js";
import { planFromSetlist } from "../src/client/lib/session-plan.js";

const SONG = "{title: Grace}\n{artist: Newton}\n[G]Amazing\n";

function loader(files: Record<string, string>) {
  return async (library: string, path: string) => {
    const content = files[`${library}/${path}`];
    if (content === undefined) throw new Error(`Missing ${library}/${path}`);
    return content;
  };
}

const setlist = (reference: string) =>
  `format: musicociel/1\ntype: setlist\ntitle: Set\nentries:\n  - id: a\n    extends: ${reference}\n    key: A\n`;

describe("planFromSetlist", () => {
  const files = {
    "local:library/set.musicociel": setlist("grace.cho"),
    "local:library/grace.cho": SONG,
  };
  const options = {
    loadSource: loader(files),
    getHead: async () => undefined,
  };

  it("inlines local songs for a session shared with other devices", async () => {
    const plan = await planFromSetlist(
      "local:library",
      "set.musicociel",
      LOCAL_SONG_COMMIT,
      { ...options, remote: true },
    );
    expect(plan).toEqual([
      {
        id: "a",
        leadsheet: { type: "chordpro", content: SONG },
        title: "Grace",
        artist: "Newton",
        key: "A",
      },
    ]);
  });

  it("keeps references to local songs for a local session", async () => {
    const plan = await planFromSetlist(
      "local:library",
      "set.musicociel",
      LOCAL_SONG_COMMIT,
      { ...options, remote: false },
    );
    expect(plan).toMatchObject([
      {
        id: "a",
        library: "local:library",
        path: "grace.cho",
        commit: LOCAL_SONG_COMMIT,
        key: "A",
      },
    ]);
  });
});
