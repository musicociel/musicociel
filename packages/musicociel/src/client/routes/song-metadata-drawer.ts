import { goto } from "$app/navigation";
import { page } from "$app/state";
import { appLinkParams, setAppLinkParam } from "../../core/app-link.js";

export function songMetadataDrawerOpen(hash: string): boolean {
  return appLinkParams(hash).get("metadata") === "1";
}

export function songMetadataDrawerHref(hash: string, open: boolean): string {
  return setAppLinkParam(hash, "metadata", open ? "1" : undefined);
}

export function openSongMetadataDrawer(): void {
  if (songMetadataDrawerOpen(page.url.hash)) return;
  const href = songMetadataDrawerHref(page.url.hash, true);
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- derived from the current resolved hash route
  void goto(href, { replaceState: true });
}

export function closeSongMetadataDrawer(): void {
  if (!songMetadataDrawerOpen(page.url.hash)) return;
  const href = songMetadataDrawerHref(page.url.hash, false);
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- derived from the current resolved hash route
  void goto(href, { replaceState: true });
}
