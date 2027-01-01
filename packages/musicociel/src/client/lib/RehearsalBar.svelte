<script lang="ts">
  import {
    Bookmark,
    BookOpenCheck,
    ChevronFirst,
    ChevronLast,
    Circle,
    ListRestart,
    Pause,
    Play,
    Repeat,
    SlidersHorizontal,
    Square,
    X,
  } from "@lucide/svelte";
  import {
    formatTime,
    type LoopRange,
    type MultitrackState,
  } from "@musicociel/multitrack";
  import * as m from "./paraglide/messages.js";
  import Button from "@musicociel/ui/Button.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  interface Props {
    state: MultitrackState;
    canRecord: boolean;
    followPlayback: boolean;
    markMode: boolean;
    loopDraftStart: number | null;
    nextSectionLabel?: string;
    playlistQueue?: boolean;
    playlistLoop?: boolean;
    canStartPlayback?: boolean;
    onPreviousSong?: () => void;
    onNextSong?: () => void;
    onTogglePlaylistLoop?: () => void;
    onPlayPause: () => void;
    onSeek: (time: number) => void;
    onRecordStart: () => void;
    onRecordStop: () => void;
    onRecordCancel: () => void;
    onLoopClick: () => void;
    onToggleFollow: () => void;
    mixerHref: string;
    onMarkNextSection: () => void;
    onToggleMarkMode: () => void;
    onClose: () => void;
  }

  let {
    state: mt,
    canRecord,
    followPlayback,
    markMode,
    loopDraftStart,
    nextSectionLabel,
    playlistQueue = false,
    playlistLoop = false,
    canStartPlayback = false,
    onPreviousSong,
    onNextSong,
    onTogglePlaylistLoop,
    onPlayPause,
    onSeek,
    onRecordStart,
    onRecordStop,
    onRecordCancel,
    onLoopClick,
    onToggleFollow,
    mixerHref,
    onMarkNextSection,
    onToggleMarkMode,
    onClose,
  }: Props = $props();

  const hasAudio = $derived(mt.duration > 0);
  const tracksLoading = $derived(
    mt.tracks.some((track) => !track.loaded && !track.error),
  );
  const tracksError = $derived(
    mt.tracks.some((track) => !track.loaded && Boolean(track.error)),
  );
  const loopState = $derived<"off" | "a" | "ab">(
    mt.loop?.enabled ? "ab" : loopDraftStart !== null ? "a" : "off",
  );
  const canFollowPlayback = $derived(
    mt.markers.length > 0 ||
      mt.tracks.some(
        (track) => track.generated === "abc-score" && track.loaded,
      ),
  );
  const loopLabel = $derived(
    loopState === "ab"
      ? m.clearLoop()
      : loopState === "a"
        ? m.setLoopEnd()
        : m.setLoopStart(),
  );

  function loopBandStyle(loop: LoopRange | null, duration: number): string {
    if (!loop?.enabled || duration <= 0) return "";
    const left = Math.max(0, Math.min(100, (loop.start / duration) * 100));
    const right = Math.max(left, Math.min(100, (loop.end / duration) * 100));
    return `left:${left}%;width:${right - left}%`;
  }

  function markerPercent(time: number, duration: number): number {
    if (duration <= 0) return 0;
    return Math.max(0, Math.min(100, (time / duration) * 100));
  }

  function handleScrub(event: Event) {
    const value = Number((event.currentTarget as HTMLInputElement).value);
    if (Number.isFinite(value)) onSeek(value);
  }
</script>

<div
  class="z-20 shrink-0 border-t border-neutral-200 bg-white/95 backdrop-blur dark:border-neutral-800 dark:bg-neutral-900/95"
  data-rehearsal-bar
>
  {#if markMode && !mt.recording && !mt.countingIn}
    <div
      class="flex items-center justify-between gap-2 border-b border-neutral-200 bg-amber-50/80 px-2 py-1.5 text-xs dark:border-neutral-800 dark:bg-amber-950/40 sm:px-3"
      data-mark-mode-bar
    >
      <span class="truncate text-amber-950 dark:text-amber-100">
        {m.markModeHint()}
      </span>
      <div class="flex shrink-0 items-center gap-1.5">
        {#if nextSectionLabel}
          <Button
            size="sm"
            variant="secondary"
            icon={Bookmark}
            class="!min-h-8 !px-2.5 !text-xs"
            onclick={onMarkNextSection}
          >
            {nextSectionLabel}
          </Button>
        {/if}
        <IconButton
          icon={X}
          label={m.close()}
          class="!h-8 !min-h-8 !w-8 !min-w-8"
          onclick={onToggleMarkMode}
        />
      </div>
    </div>
  {/if}

  {#if mt.countingIn}
    <div
      class="flex h-12 items-center gap-2 px-2 sm:px-3"
      role="status"
      aria-live="polite"
    >
      <span
        class="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-rose-600 px-2 text-xs font-bold text-white tabular-nums"
      >
        {mt.countInBeat}
      </span>
      <span class="text-sm font-medium text-neutral-800 dark:text-neutral-100">
        {m.countingIn()}
      </span>
      <div
        class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
        aria-label={m.inputLevel()}
      >
        <div
          class="h-full bg-emerald-500 transition-[width] duration-75"
          style={`width:${Math.round(mt.inputLevel * 100)}%`}
        ></div>
      </div>
      <Button
        size="sm"
        variant="secondary"
        class="!min-h-8 !px-2.5 !text-xs"
        onclick={onRecordCancel}
      >
        {m.cancel()}
      </Button>
    </div>
  {:else if mt.recording}
    <div
      class="flex h-12 items-center gap-2 px-2 sm:px-3"
      role="status"
      aria-live="polite"
      data-recording-active
    >
      <span class="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-rose-600"
      ></span>
      <span
        class="shrink-0 text-xs font-semibold tabular-nums text-rose-700 dark:text-rose-400"
      >
        {formatTime(mt.currentTime)}
      </span>
      <div
        class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
        aria-label={m.inputLevel()}
      >
        <div
          class="h-full bg-rose-500 transition-[width] duration-75"
          style={`width:${Math.round(mt.inputLevel * 100)}%`}
        ></div>
      </div>
      <IconButton
        icon={X}
        label={m.cancelRecording()}
        class="!h-9 !min-h-9 !w-9 !min-w-9"
        onclick={onRecordCancel}
      />
      <Button
        size="sm"
        variant="danger"
        icon={Square}
        class="!min-h-9 !px-3 !text-xs"
        onclick={onRecordStop}
      >
        {m.stop()}
      </Button>
    </div>
  {:else}
    <div class="flex h-12 items-center gap-1 px-1.5 sm:gap-2 sm:px-3">
      {#if playlistQueue && onPreviousSong}
        <IconButton
          icon={ChevronFirst}
          label={m.previousSong()}
          class="!h-9 !min-h-9 !w-9 !min-w-9 shrink-0"
          onclick={onPreviousSong}
        />
      {/if}
      <IconButton
        icon={mt.playing ? Pause : Play}
        label={mt.playing ? m.pause() : m.play()}
        disabled={!hasAudio && !canStartPlayback}
        class={`!h-9 !min-h-9 !w-9 !min-w-9 shrink-0 ${
          mt.playing ? "!bg-brand-600 !text-white hover:!bg-brand-700" : ""
        }`}
        onclick={onPlayPause}
      />

      {#if playlistQueue && onNextSong}
        <IconButton
          icon={ChevronLast}
          label={m.nextSong()}
          class="!h-9 !min-h-9 !w-9 !min-w-9 shrink-0"
          onclick={onNextSong}
        />
      {/if}
      {#if playlistQueue && onTogglePlaylistLoop}
        <IconButton
          icon={ListRestart}
          label={m.repeatPlaylist()}
          pressed={playlistLoop}
          class={`!h-9 !min-h-9 !w-9 !min-w-9 shrink-0 ${
            playlistLoop
              ? "!bg-brand-50 !text-brand-700 dark:!bg-brand-950 dark:!text-brand-200"
              : ""
          }`}
          onclick={onTogglePlaylistLoop}
        />
      {/if}

      <IconButton
        icon={Circle}
        label={m.record()}
        title={canRecord ? m.record() : m.microphoneNeedsHttps()}
        disabled={!canRecord}
        class="!h-9 !min-h-9 !w-9 !min-w-9 shrink-0 text-rose-600 hover:text-rose-700 dark:text-rose-400"
        onclick={onRecordStart}
      />

      <div class="relative flex min-w-0 flex-1 items-center">
        {#if mt.loop?.enabled && mt.duration > 0}
          <div
            class="pointer-events-none absolute top-1/2 h-2 -translate-y-1/2 rounded-full bg-brand-400/40 dark:bg-brand-500/40"
            style={loopBandStyle(mt.loop, mt.duration)}
          ></div>
        {/if}
        {#if mt.duration > 0}
          {#each mt.markers as marker (marker.position.section)}
            <span
              class="pointer-events-none absolute top-1/2 h-3 w-0.5 -translate-y-1/2 rounded-full bg-amber-500/80"
              style={`left:${markerPercent(marker.time, mt.duration)}%`}
            ></span>
          {/each}
        {/if}
        <input
          type="range"
          min="0"
          max={mt.duration || 0}
          step="0.05"
          value={Math.min(mt.currentTime, mt.duration)}
          disabled={!hasAudio}
          aria-label={m.seekTimeline()}
          class="relative z-10 h-6 w-full accent-brand-600"
          oninput={handleScrub}
        />
      </div>

      <span
        class="hidden w-24 shrink-0 justify-center text-center text-xs text-neutral-600 tabular-nums dark:text-neutral-300 sm:inline-flex"
      >
        {#if tracksLoading}
          <span
            class="h-3 w-3 animate-spin rounded-full border border-neutral-400 border-t-transparent"
            role="status"
            aria-label={m.loading()}
          ></span>
        {:else if tracksError && mt.duration === 0}
          {m.error()}
        {:else}
          {formatTime(mt.currentTime)} / {formatTime(mt.duration)}
        {/if}
      </span>
      <span
        class="inline-flex w-10 shrink-0 justify-center text-center text-[11px] text-neutral-600 tabular-nums dark:text-neutral-300 sm:hidden"
      >
        {#if tracksLoading}
          <span
            class="h-3 w-3 animate-spin rounded-full border border-neutral-400 border-t-transparent"
            role="status"
            aria-label={m.loading()}
          ></span>
        {:else if tracksError && mt.duration === 0}
          {m.error()}
        {:else}
          {formatTime(mt.currentTime)}
        {/if}
      </span>

      <button
        type="button"
        aria-label={loopLabel}
        title={loopLabel}
        aria-pressed={loopState !== "off"}
        disabled={!hasAudio}
        onclick={onLoopClick}
        class={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-0.5 rounded-lg border px-1.5 text-xs font-semibold transition-colors disabled:opacity-45 ${
          loopState === "ab"
            ? "border-brand-600 bg-brand-600 text-white"
            : loopState === "a"
              ? "border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
              : "border-transparent text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
        }`}
      >
        <Repeat size={14} strokeWidth={2} aria-hidden="true" />
        <span class="hidden sm:inline">
          {loopState === "a" ? "A…" : "A–B"}
        </span>
      </button>

      <IconButton
        icon={BookOpenCheck}
        label={m.followPlayback()}
        pressed={followPlayback}
        disabled={!canFollowPlayback}
        class={`!h-9 !min-h-9 !w-9 !min-w-9 shrink-0 ${
          followPlayback && canFollowPlayback
            ? "!bg-brand-50 !text-brand-700 dark:!bg-brand-950 dark:!text-brand-200"
            : ""
        }`}
        onclick={onToggleFollow}
      />

      <!-- eslint-disable svelte/no-navigation-without-resolve -->
      <a
        href={mixerHref}
        aria-label={m.mixer()}
        title={m.mixer()}
        class="relative inline-flex h-9 min-h-9 min-w-9 shrink-0 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-white"
      >
        <SlidersHorizontal size={18} strokeWidth={1.9} aria-hidden="true" />
        {#if mt.tracks.length > 0}
          <span
            class="absolute right-0.5 top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white tabular-nums"
          >
            {mt.tracks.length}
          </span>
        {/if}
      </a>
      <!-- eslint-enable svelte/no-navigation-without-resolve -->

      <IconButton
        icon={X}
        label={m.close()}
        class="!h-8 !min-h-8 !w-8 !min-w-8 shrink-0"
        onclick={onClose}
      />
    </div>
  {/if}
</div>
