import {
  automaticLibrarySyncStorageKey,
  readAutomaticLibrarySync,
  writeAutomaticLibrarySync,
} from "./library-sync.js";

let automaticSync = $state(readAutomaticLibrarySync());

export function automaticLibrarySyncEnabled(): boolean {
  return automaticSync;
}

export function setAutomaticLibrarySync(enabled: boolean): void {
  automaticSync = enabled;
  writeAutomaticLibrarySync(enabled);
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === automaticLibrarySyncStorageKey || event.key === null) {
      automaticSync = readAutomaticLibrarySync();
    }
  });
}
