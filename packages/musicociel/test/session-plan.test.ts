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

describe("planFromSetlist with arrangement entries", () => {
  const arrangementFiles = {
    "local:library/set.musicociel": setlist("grace-gospel.musicociel"),
    "local:library/grace-gospel.musicociel":
      "format: musicociel/1\nextends: grace.musicociel\ntitle: Grace (gospel)\n",
    "local:library/grace.musicociel":
      "format: musicociel/1\nextends: grace.cho\nkey: G\n",
    "local:library/grace.cho": SONG,
  };
  const options = {
    loadSource: loader(arrangementFiles),
    getHead: async () => undefined,
  };

  it("keeps the arrangement reference and extracts metadata from the resolved song", async () => {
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
        path: "grace-gospel.musicociel",
        commit: LOCAL_SONG_COMMIT,
        title: "Grace (gospel)",
        key: "A",
      },
    ]);
  });

  it("inlines the resolved song content for remote sessions", async () => {
    const plan = await planFromSetlist(
      "local:library",
      "set.musicociel",
      LOCAL_SONG_COMMIT,
      { ...options, remote: true },
    );
    expect(plan[0]?.leadsheet).toEqual({ type: "chordpro", content: SONG });
    expect(plan[0]?.title).toBe("Grace (gospel)");
  });
});
