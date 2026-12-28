import { librarySnapshotUrl } from "./api.js";
import type { ClientPublicationStore } from "./storage.js";

export async function cachePinnedSongSource(
  path: string,
  commit: string,
  bytes: Uint8Array,
  store: Pick<ClientPublicationStore, "putSnapshot">,
): Promise<void> {
  await store.putSnapshot(commit, path, bytes);
}

export async function loadPinnedSongSource(
  library: string,
  path: string,
  commit: string,
  store: ClientPublicationStore,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  let bytes = await store.getSnapshot(commit, path);
  if (!bytes) {
    const response = await fetcher(librarySnapshotUrl(library, commit, path));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
    try {
      await store.putSnapshot(commit, path, bytes);
    } catch (cause) {
      console.warn("Could not cache pinned session song", cause);
    }
  }
  return new TextDecoder().decode(bytes);
}
