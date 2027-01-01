import {
  playbackState,
  standalonePlaybackKey,
  startSongPlayback,
  type SongPlaybackStartResult,
} from "./playback-controller.svelte.js";
import {
  isSongArrangementPlaybackData,
  loadSongArrangement,
  type SongArrangementPlaybackData,
  type SongArrangementScoreInput,
} from "./song-arrangement.js";

export interface PrepareSongArrangementPlaybackOptions {
  library: string;
  path: string;
  title: string;
  returnHref: string;
  autoplay?: boolean;
  force?: boolean;
  reload?: boolean;
  getScore?: () =>
    SongArrangementScoreInput | Promise<SongArrangementScoreInput>;
}

export async function prepareSongArrangementPlayback(
  options: PrepareSongArrangementPlaybackOptions,
): Promise<SongPlaybackStartResult> {
  return startSongPlayback({
    library: options.library,
    path: options.path,
    title: options.title,
    returnHref: options.returnHref,
    ...(options.autoplay !== undefined ? { autoplay: options.autoplay } : {}),
    ...(options.force !== undefined ? { force: options.force } : {}),
    ...(options.reload !== undefined ? { reload: options.reload } : {}),
    load: async ({ engine, signal }) => {
      const loaded = await loadSongArrangement({
        library: options.library,
        path: options.path,
        engine,
        signal,
        getScore: options.getScore,
      });
      return {
        data: loaded.data,
        ...(loaded.scoreKey ? { scoreKey: loaded.scoreKey } : {}),
        ...(loaded.scoreTimeline
          ? { scoreTimeline: loaded.scoreTimeline }
          : {}),
      };
    },
  });
}

export function currentSongArrangementPlaybackData(
  library: string,
  path: string,
): SongArrangementPlaybackData | undefined {
  if (playbackState.item?.key !== standalonePlaybackKey(library, path)) {
    return undefined;
  }
  const data = playbackState.entryData;
  return isSongArrangementPlaybackData(data, library, path) ? data : undefined;
}
