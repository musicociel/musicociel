<script lang="ts">
  import {
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    ListMusic,
  } from "@lucide/svelte";
  import type { ChordProSong } from "@musicociel/chordpro";
  import type { AbcScoreMusicPosition } from "../../../../../../core/abc-score-sync.js";
  import {
    notationForChordNameStyle,
    type ChordNameStyle,
    type SongDisplayMode,
  } from "#lib/song-layout";
  import * as m from "#lib/paraglide/messages.js";
  import SongText from "#lib/SongText.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  interface Props {
    comment: string | undefined;
    song: ChordProSong | undefined;
    error: string;
    displayMode: SongDisplayMode;
    semitones: number;
    capo: number;
    chordNames: ChordNameStyle;
    fontSize: number;
    scoreZoom: number;
    page: number;
    pageCount: number;
    onPageCount: (count: number) => void;
    scorePositions?: AbcScoreMusicPosition[];
    followScorePosition?: boolean;
    onSelectScorePosition?: (position: AbcScoreMusicPosition) => void;
    entryIndex: number;
    entryCount: number;
    onStepSong: (direction: 1 | -1) => void;
    onChangePage: (offset: number) => void;
    onShowList: () => void;
    onTouchStart: (event: globalThis.TouchEvent) => void;
    onTouchEnd: (event: globalThis.TouchEvent) => void;
  }

  let {
    comment,
    song,
    error,
    displayMode,
    semitones,
    capo,
    chordNames,
    fontSize,
    scoreZoom,
    page,
    pageCount,
    onPageCount,
    scorePositions = [],
    followScorePosition = false,
    onSelectScorePosition,
    entryIndex,
    entryCount,
    onStepSong,
    onChangePage,
    onShowList,
    onTouchStart,
    onTouchEnd,
  }: Props = $props();
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="flex h-full min-h-0 flex-col"
  ontouchstart={onTouchStart}
  ontouchend={onTouchEnd}
>
  <div class="relative min-h-0 flex-1 overflow-hidden">
    {#if comment}
      <div
        class="border-b border-amber-200 bg-amber-50/80 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
      >
        {comment}
      </div>
    {/if}
    {#if song}
      <SongText
        {song}
        showChords={displayMode !== "lyrics"}
        showScore={displayMode === "score"}
        {semitones}
        {capo}
        displayNotation={notationForChordNameStyle(chordNames)}
        {fontSize}
        {scoreZoom}
        {page}
        {onPageCount}
        {scorePositions}
        {followScorePosition}
        {onSelectScorePosition}
      />
    {:else if error}
      <p class="p-6 text-center text-sm text-red-700 dark:text-red-300">
        {error}
      </p>
    {/if}
  </div>

  <footer
    class="flex shrink-0 items-center justify-between gap-2 border-t border-neutral-200 bg-white px-3 py-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-900"
  >
    <div class="flex items-center gap-1">
      <IconButton
        icon={ChevronUp}
        label={m.previousSong()}
        disabled={entryIndex <= 0}
        onclick={() => onStepSong(-1)}
      />
      <span class="min-w-12 text-center text-xs font-medium tabular-nums">
        {entryIndex + 1} / {entryCount}
      </span>
      <IconButton
        icon={ChevronDown}
        label={m.nextSong()}
        disabled={entryIndex < 0 || entryIndex >= entryCount - 1}
        onclick={() => onStepSong(1)}
      />
    </div>

    {#if pageCount > 1}
      <div class="flex items-center gap-1">
        <IconButton
          icon={ChevronLeft}
          label={m.previousPage()}
          disabled={page <= 0}
          onclick={() => onChangePage(-1)}
        />
        <span class="min-w-10 text-center text-xs tabular-nums">
          {page + 1} / {pageCount}
        </span>
        <IconButton
          icon={ChevronRight}
          label={m.nextPage()}
          disabled={page >= pageCount - 1}
          onclick={() => onChangePage(1)}
        />
      </div>
    {/if}

    <Button variant="secondary" icon={ListMusic} onclick={onShowList}>
      {m.backToList()}
    </Button>
  </footer>
</div>
