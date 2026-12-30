import {
  disabledLibrariesStorageKey,
  readDisabledLibraries,
  writeDisabledLibraries,
} from "./library-availability.js";

let disabledLibraries = $state<string[]>(readDisabledLibraries());

export function isLibraryEnabled(id: string): boolean {
  return !disabledLibraries.includes(id);
}

export function setLibraryEnabled(id: string, enabled: boolean) {
  if (enabled) {
    disabledLibraries = disabledLibraries.filter((item) => item !== id);
  } else if (!disabledLibraries.includes(id)) {
    disabledLibraries.push(id);
  }
  writeDisabledLibraries(disabledLibraries);
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === disabledLibrariesStorageKey || event.key === null) {
      disabledLibraries = readDisabledLibraries();
    }
  });
}
