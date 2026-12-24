import { sha256 } from "@musicociel/publication/client";
import type { IndexedDbPublicationStore } from "./storage.js";

export class SongNotFoundError extends Error {
  constructor() {
    super("Song no longer exists");
    this.name = "SongNotFoundError";
  }
}

export async function cacheOnlineSongContent(
  store: Pick<IndexedDbPublicationStore, "put" | "putSnapshot">,
  path: string,
  bytes: Uint8Array,
  etag: string | null,
): Promise<void> {
  const commit = etag?.replace(/^"|"$/gu, "");
  const version =
    commit && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/iu.test(commit)
      ? commit
      : undefined;
  await store.put(path, bytes, sha256(bytes), version);
  if (!version) return;
  await store.putSnapshot(version, path, bytes);
}

export async function resolveSongContent(
  response: Response | undefined,
  getCached: () => Promise<Uint8Array | undefined>,
  deleteCached: () => Promise<void>,
  cacheOnline?: (bytes: Uint8Array, response: Response) => Promise<void>,
): Promise<{ text: string; offline: boolean }> {
  if (response?.status === 404) {
    await deleteCached().catch(() => {});
    throw new SongNotFoundError();
  }
  if (response) {
    if (!response.ok)
      throw new Error(`Song request failed: ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (cacheOnline) {
      try {
        await cacheOnline(bytes, response);
      } catch {
        // Cache failures must not prevent the online song from opening.
      }
    }
    return { text: new TextDecoder().decode(bytes), offline: false };
  }
  const cached = await getCached();
  if (!cached) throw new Error("Song is unavailable");
  return { text: new TextDecoder().decode(cached), offline: true };
}
