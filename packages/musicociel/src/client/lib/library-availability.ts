export const disabledLibrariesStorageKey = "musicociel.disabledLibraries";

export function readDisabledLibraries(): string[] {
  try {
    const value: unknown = JSON.parse(
      globalThis.localStorage?.getItem(disabledLibrariesStorageKey) ?? "[]",
    );
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

export function writeDisabledLibraries(value: readonly string[]) {
  try {
    if (value.length) {
      globalThis.localStorage?.setItem(
        disabledLibrariesStorageKey,
        JSON.stringify(value),
      );
    } else {
      globalThis.localStorage?.removeItem(disabledLibrariesStorageKey);
    }
  } catch {
    // Persistence is best-effort when storage is unavailable.
  }
}

export function isLibraryEnabledLocally(id: string): boolean {
  return !readDisabledLibraries().includes(id);
}
