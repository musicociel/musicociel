import { sha256 } from "@musicociel/publication/client";
import type { IndexedDbPublicationStore } from "./storage.js";

export async function cacheOnlineSetlistContent(
  store: Pick<IndexedDbPublicationStore, "put" | "putSnapshot">,
  path: string,
  bytes: Uint8Array,
  commit: string,
): Promise<void> {
  try {
    await store.put(path, bytes, sha256(bytes));
  } catch (cause) {
    console.warn("Could not cache setlist content", cause);
  }
  if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/iu.test(commit)) {
    try {
      await store.putSnapshot(commit, path, bytes);
    } catch (cause) {
      console.warn("Could not cache pinned setlist content", cause);
    }
  }
}
