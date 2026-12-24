import { writable } from "svelte/store";

const storageKey = "musicociel.globalSearch.query";

function storedQuery(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(storageKey) ?? "";
  } catch {
    return "";
  }
}

export const globalSearchQuery = writable(storedQuery());

globalSearchQuery.subscribe((query) => {
  if (typeof window === "undefined") return;
  try {
    if (query) window.sessionStorage.setItem(storageKey, query);
    else window.sessionStorage.removeItem(storageKey);
  } catch {
    return;
  }
});
