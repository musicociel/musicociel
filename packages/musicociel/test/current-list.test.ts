import { describe, expect, it } from "vitest";
import { parseSetlist } from "@musicociel/format";
import {
  clearCurrentList,
  clearSetlistDraft,
  getCurrentList,
  getSetlistDraft,
  hasSetlistDraft,
  saveSetlistDraft,
  setCurrentSetlist,
} from "../src/client/lib/current-list.js";
import {
  getCurrentSession,
  setCurrentSession,
} from "../src/client/lib/current-session.js";
import {
  renameSetlist,
  setlistFromSessionPlan,
} from "../src/client/lib/setlist.js";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

describe("current-list store & setlist drafts", () => {
  it("replaces an active session when a setlist becomes the current list", () => {
    clearCurrentList();

    setCurrentSession({
      room: "room-1",
      name: "Sunday Live",
      rights: ["host"],
    });
    expect(getCurrentSession()?.room).toBe("room-1");
    expect(getCurrentList()).toEqual({
      kind: "session",
      room: "room-1",
      name: "Sunday Live",
      rights: ["host"],
    });

    setCurrentSetlist({
      library: "choir",
      path: "setlists/sunday.musicociel",
      name: "Sunday Setlist",
      canEdit: true,
    });
    expect(getCurrentSession()).toBeNull();
    expect(getCurrentList()).toEqual({
      kind: "setlist",
      library: "choir",
      path: "setlists/sunday.musicociel",
      name: "Sunday Setlist",
      canEdit: true,
    });

    clearCurrentList();
    expect(getCurrentList()).toBeNull();
  });

  it("stages, reads, and clears setlist drafts", () => {
    const storage = memoryStorage();
    const lib = "choir";
    const path = "setlists/sunday.musicociel";

    expect(hasSetlistDraft(lib, path, storage)).toBe(false);
    saveSetlistDraft(lib, path, "draft-yaml", "base-yaml", storage);
    expect(hasSetlistDraft(lib, path, storage)).toBe(true);
    expect(getSetlistDraft(lib, path, storage)).toMatchObject({
      library: lib,
      path,
      draftSource: "draft-yaml",
      baseSource: "base-yaml",
    });

    clearSetlistDraft(lib, path, storage);
    expect(hasSetlistDraft(lib, path, storage)).toBe(false);
  });

  it("isolates setlist drafts across different accounts", () => {
    const storage = memoryStorage();
    const lib = "choir";
    const path = "setlists/sunday.musicociel";

    saveSetlistDraft(lib, path, "alice-draft", "base", storage, "user:alice");
    expect(hasSetlistDraft(lib, path, storage, "user:alice")).toBe(true);
    expect(hasSetlistDraft(lib, path, storage, "user:bob")).toBe(false);
    expect(hasSetlistDraft(lib, path, storage, "anonymous")).toBe(false);
    expect(getSetlistDraft(lib, path, storage, "user:bob")).toBeNull();
  });

  it("converts a mixed session plan into a setlist with relative, lib://, and inline entries", () => {
    const commit = "a".repeat(40);
    const yaml = setlistFromSessionPlan({
      title: "Mixed Worship",
      targetLibrary: "choir",
      targetSetlistPath: "setlists/sunday.musicociel",
      plan: [
        {
          id: "same-lib",
          library: "choir",
          path: "songs/grace.cho",
          commit,
          title: "Amazing Grace",
          key: "G",
          capo: 2,
          comment: "Acoustic intro",
        },
        {
          id: "other-lib",
          library: "curated",
          path: "hymns/holy.cho",
          commit,
          title: "Holy Holy Holy",
        },
        {
          id: "inline-1",
          title: "Closing Prayer",
          leadsheet: {
            type: "chordpro",
            content: "{title: Closing Prayer}\n[G]Amen",
          },
          comment: "Softly",
        },
        {
          id: "inline-abc",
          title: "Instrumental",
          leadsheet: {
            type: "abc",
            content: "X:1\nT:Instrumental\nK:C\nC4",
          },
        },
      ],
    });

    const parsed = parseSetlist(yaml);
    expect(parsed.title).toBe("Mixed Worship");
    expect(parsed.entries).toEqual([
      {
        id: "same-lib",
        extends: "../songs/grace.cho",
        title: "Amazing Grace",
        key: "G",
        capo: 2,
        comment: "Acoustic intro",
      },
      {
        id: "other-lib",
        extends: "lib://curated/hymns/holy.cho",
        title: "Holy Holy Holy",
      },
      {
        id: "inline-1",
        title: "Closing Prayer",
        leadsheet: {
          type: "chordpro",
          content: "{title: Closing Prayer}\n[G]Amen",
        },
        comment: "Softly",
      },
      {
        id: "inline-abc",
        title: "Instrumental",
        leadsheet: {
          type: "abc",
          content: "X:1\nT:Instrumental\nK:C\nC4",
        },
      },
    ]);

    const renamed = renameSetlist(yaml, "Evening Worship");
    expect(parseSetlist(renamed).title).toBe("Evening Worship");
  });
});
