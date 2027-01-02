export const automaticLibrarySyncStorageKey = "musicociel.automaticLibrarySync";

export function readAutomaticLibrarySync(
  storage: Storage | undefined = globalThis.localStorage,
): boolean {
  try {
    return storage?.getItem(automaticLibrarySyncStorageKey) === "true";
  } catch {
    return false;
  }
}

export function writeAutomaticLibrarySync(
  enabled: boolean,
  storage: Storage | undefined = globalThis.localStorage,
): void {
  try {
    if (enabled) {
      storage?.setItem(automaticLibrarySyncStorageKey, "true");
    } else {
      storage?.removeItem(automaticLibrarySyncStorageKey);
    }
  } catch {
    // Persistence is best-effort when storage is unavailable.
  }
}
