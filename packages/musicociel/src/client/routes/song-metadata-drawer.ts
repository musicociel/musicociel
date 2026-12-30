import { goto } from "$app/navigation";
import { page } from "$app/state";
import { appLinkParams, setAppLinkParam } from "../../core/app-link.js";

export function songMetadataDrawerOpen(hash: string): boolean {
  return appLinkParams(hash).get("metadata") === "1";
}

export function openSongMetadataDrawer(): void {
  if (songMetadataDrawerOpen(page.url.hash)) return;
  const href = setAppLinkParam(page.url.hash, "metadata", "1");
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- derived from the current resolved hash route
  void goto(href, { replaceState: true });
}

export function closeSongMetadataDrawer(): void {
  if (!songMetadataDrawerOpen(page.url.hash)) return;
  const href = setAppLinkParam(page.url.hash, "metadata", undefined);
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- derived from the current resolved hash route
  void goto(href, { replaceState: true });
}
