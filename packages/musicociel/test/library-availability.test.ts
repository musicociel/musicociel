import { MemoryPublicationStore } from "@musicociel/publication/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  disabledLibrariesStorageKey,
  isLibraryEnabledLocally,
  readDisabledLibraries,
  writeDisabledLibraries,
} from "../src/client/lib/library-availability.js";
import { syncLibraryPublication } from "../src/client/lib/library.js";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("library availability", () => {
  it("keeps libraries enabled by default and persists disabled identifiers", () => {
    vi.stubGlobal("localStorage", memoryStorage());

    expect(isLibraryEnabledLocally("songs")).toBe(true);
    writeDisabledLibraries(["songs"]);
    expect(isLibraryEnabledLocally("songs")).toBe(false);
    expect(isLibraryEnabledLocally("other")).toBe(true);
    expect(readDisabledLibraries()).toEqual(["songs"]);

    writeDisabledLibraries([]);
    expect(isLibraryEnabledLocally("songs")).toBe(true);
    expect(localStorage.getItem(disabledLibrariesStorageKey)).toBeNull();
  });

  it("synchronizes a disabled library when explicitly requested", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    writeDisabledLibraries(["songs"]);
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            format: 1,
            version: "a".repeat(40),
            files: [],
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;

    await syncLibraryPublication(
      { id: "songs", name: "songs" },
      new MemoryPublicationStore(),
      "http://musicociel.test",
      fetcher,
    );

    expect(fetcher).toHaveBeenCalledWith(
      new URL("http://musicociel.test/api/libraries/songs/publication.json"),
      { cache: "no-cache" },
    );
  });

  it("ignores malformed or non-string persisted values", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    localStorage.setItem(disabledLibrariesStorageKey, "not json");
    expect(readDisabledLibraries()).toEqual([]);

    localStorage.setItem(
      disabledLibrariesStorageKey,
      JSON.stringify(["songs", 1, null, "constructor"]),
    );
    expect(readDisabledLibraries()).toEqual(["songs", "constructor"]);
    expect(isLibraryEnabledLocally("constructor")).toBe(false);
  });
});
