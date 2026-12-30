import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_SLIDE_LINES,
  isInlinePlanEntry,
  isLibraryPlanEntry,
  isSessionPlan,
  isSessionState,
  MAX_INLINE_LEADSHEET_LENGTH,
  sessionMaxSlideLines,
} from "../src/protocol/index.js";

describe("session protocol", () => {
  it("rejects duplicate plan entry IDs", () => {
    const entry = {
      id: "entry-1",
      library: "choir",
      path: "song.cho",
      commit: "a".repeat(40),
    };

    expect(isSessionPlan([entry])).toBe(true);
    expect(isSessionPlan([entry, { ...entry, path: "another-song.cho" }])).toBe(
      false,
    );
    expect(isSessionPlan([entry, { ...entry, id: "entry-2" }])).toBe(true);
  });

  it("accepts only integer plan capos from -11 through 11", () => {
    const entry = {
      id: "entry-1",
      library: "choir",
      path: "song.cho",
      commit: "a".repeat(40),
    };
    expect(isSessionPlan([{ ...entry, capo: -11 }])).toBe(true);
    expect(isSessionPlan([{ ...entry, capo: 11 }])).toBe(true);
    for (const capo of [-12, 12, 1.5]) {
      expect(isSessionPlan([{ ...entry, capo }])).toBe(false);
    }
  });

  it("validates live entry and optional slide state", () => {
    expect(isSessionState({ entry: "song" })).toBe(true);
    expect(isSessionState({ maxSlideLines: 3 })).toBe(true);
    expect(isSessionState({ entry: "" })).toBe(false);
    expect(isSessionState({ entry: undefined })).toBe(false);
    expect(
      isSessionState({
        entry: "song",
        slide: { entry: "song", section: 0 },
      }),
    ).toBe(true);
    expect(
      isSessionState({
        entry: "song",
        slide: { entry: "other-song", section: 2 },
      }),
    ).toBe(true);
    expect(
      isSessionState({
        entry: "song",
        slide: { entry: "song", section: -1 },
      }),
    ).toBe(false);
    expect(
      isSessionState({
        entry: "song",
        slide: { entry: "song", section: 1.5 },
      }),
    ).toBe(false);
    expect(
      isSessionState({
        entry: "song",
        slide: { entry: "song", section: 0, sourcePosition: 65 },
      }),
    ).toBe(true);
    for (const sourcePosition of [-1, 1.5]) {
      expect(
        isSessionState({
          entry: "song",
          slide: { entry: "song", section: 0, sourcePosition },
        }),
      ).toBe(false);
    }
    expect(isSessionState({ entry: "song", position: { section: 0 } })).toBe(
      false,
    );
  });

  it("validates the optional session slide line limit", () => {
    expect(sessionMaxSlideLines(undefined)).toBe(DEFAULT_MAX_SLIDE_LINES);
    expect(sessionMaxSlideLines({ maxSlideLines: 0 })).toBe(0);
    expect(isSessionState({ entry: "song", maxSlideLines: 0 })).toBe(true);
    expect(isSessionState({ entry: "song", maxSlideLines: 50 })).toBe(true);
    for (const maxSlideLines of [-1, 51, 2.5, null]) {
      expect(isSessionState({ entry: "song", maxSlideLines })).toBe(false);
    }
  });

  it("validates inline leadsheet plan entries", () => {
    const inlineEntry = {
      id: "inline-1",
      title: "Closing Prayer",
      leadsheet: {
        type: "chordpro" as const,
        content: "{title: Closing Prayer}\n[G]Amen",
      },
      key: "G",
      comment: "Softly",
    };
    const libraryEntry = {
      id: "lib-1",
      library: "choir",
      path: "song.cho",
      commit: "a".repeat(40),
    };

    expect(isSessionPlan([inlineEntry, libraryEntry])).toBe(true);
    expect(
      isSessionPlan([
        {
          id: "inline-abc",
          leadsheet: { type: "abc", content: "X:1\nK:C\nC4" },
        },
        {
          id: "inline-nwctxt",
          leadsheet: {
            type: "nwctxt",
            content: "!NoteWorthyComposer(2.751)\n!NoteWorthyComposer-End",
          },
        },
      ]),
    ).toBe(true);
    expect(isInlinePlanEntry(inlineEntry)).toBe(true);
    expect(isLibraryPlanEntry(inlineEntry)).toBe(false);
    expect(isInlinePlanEntry(libraryEntry)).toBe(false);
    expect(isLibraryPlanEntry(libraryEntry)).toBe(true);

    // Rejects mixed inline + library fields
    expect(isSessionPlan([{ ...inlineEntry, library: "choir" }])).toBe(false);
    // Rejects unknown format
    expect(
      isSessionPlan([
        {
          id: "bad-format",
          leadsheet: { type: "pdf", content: "data" },
        },
      ]),
    ).toBe(false);
    // Rejects oversized inline leadsheets
    expect(
      isSessionPlan([
        {
          id: "too-big",
          leadsheet: {
            type: "chordpro",
            content: "a".repeat(MAX_INLINE_LEADSHEET_LENGTH + 1),
          },
        },
      ]),
    ).toBe(false);
  });
});
