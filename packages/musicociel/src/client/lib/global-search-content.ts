import { sha256 } from "@musicociel/publication/client";
import type { GlobalSearchSong } from "./global-search.js";
import { repositories } from "./repositories.js";

export async function readGlobalSearchSongBytes(
  song: GlobalSearchSong,
): Promise<Uint8Array> {
  const backend = await repositories.get(song.library);
  if (!backend) throw new Error(`Library not found: ${song.library}`);

  async function verify(bytes: Uint8Array): Promise<Uint8Array> {
    if (sha256(bytes) !== song.contentHash)
      throw new Error(`Indexed song changed: ${song.library}/${song.path}`);
    return bytes;
  }

  if (!repositories.isLocal(song.library) && backend.readAt) {
    try {
      return await verify(await backend.readAt(song.commit, song.path));
    } catch {
      // A force-pushed commit may be unreachable; the current file can still
      // satisfy the index when its content is unchanged.
    }
  }
  return verify(await backend.read(song.path));
}
