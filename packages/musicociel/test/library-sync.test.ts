import { describe, expect, it } from "vitest";
import {
  automaticLibrarySyncStorageKey,
  readAutomaticLibrarySync,
  writeAutomaticLibrarySync,
} from "../src/client/lib/library-sync.js";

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

describe("automatic library synchronization", () => {
  it("is disabled by default and persists only the opt-in", () => {
    const storage = memoryStorage();

    expect(readAutomaticLibrarySync(storage)).toBe(false);

    writeAutomaticLibrarySync(true, storage);
    expect(readAutomaticLibrarySync(storage)).toBe(true);
    expect(storage.getItem(automaticLibrarySyncStorageKey)).toBe("true");

    writeAutomaticLibrarySync(false, storage);
    expect(readAutomaticLibrarySync(storage)).toBe(false);
    expect(storage.getItem(automaticLibrarySyncStorageKey)).toBeNull();
  });
});
