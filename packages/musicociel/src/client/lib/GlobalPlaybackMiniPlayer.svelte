<script lang="ts">
  import { page } from "$app/state";
  import {
    ChevronFirst,
    ChevronLast,
    ListMusic,
    ListRestart,
    Pause,
    Play,
    X,
  } from "@lucide/svelte";
  import { formatTime } from "@musicociel/multitrack";
  import {
    playbackNextSong,
    playbackPlayPause,
    playbackPreviousSong,
    playbackSeek,
    playbackItemMatchesSong,
    playbackState,
    stopGlobalPlayback,
    togglePlaylistLoop,
  } from "./playback-controller.svelte.js";
  import PlaylistVoiceSettingsDrawer from "./PlaylistVoiceSettingsDrawer.svelte";
  import * as m from "./paraglide/messages.js";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  let voicesOpen = $state(false);

  const item = $derived(playbackState.item);
  const mt = $derived(playbackState.mt);
  const isPlaylist = $derived(
    item?.kind === "playlist-entry" && playbackState.playlistActive,
  );
  const hiddenOnFullPlayerPage = $derived(
    (page.route.id === "/lib/[library]/song/[...path]" ||
      page.route.id === "/lib/[library]/daw/[...path]") &&
      playbackItemMatchesSong(
        item,
        page.params.library ?? "",
        page.params.path ?? "",
      ),
  );
  const outputRoute = $derived(
    page.route.id === "/obs" ||
      page.route.id === "/display" ||
      page.route.id === "/projector",
  );
  const visible = $derived(
    Boolean(item) &&
      (mt.tracks.length > 0 ||
        playbackState.itemLoading ||
        playbackState.skippedSongs > 0) &&
      !hiddenOnFullPlayerPage &&
      !outputRoute,
  );
  const progress = $derived(Math.min(mt.currentTime, mt.duration || 0));
  const queueIndex = $derived((item?.queueIndex ?? -1) + 1);
  const queueCount = $derived(item?.queueCount ?? 0);

  function handleSeek(event: Event) {
    const value = Number((event.currentTarget as HTMLInputElement).value);
    if (Number.isFinite(value)) playbackSeek(value);
  }
</script>

{#if visible && item}
  <footer
    class="relative z-50 shrink-0 border-t border-neutral-200 bg-white/95 shadow-[0_-4px_18px_rgb(0_0_0/0.06)] backdrop-blur dark:border-neutral-800 dark:bg-neutral-900/95"
    data-global-playback-miniplayer
  >
    <div
      class="flex min-h-14 items-center gap-1.5 px-2 py-1.5 sm:gap-2 sm:px-3"
    >
      {#if isPlaylist}
        <IconButton
          icon={ChevronFirst}
          label={m.previousSong()}
          class="!h-9 !min-h-9 !w-9 !min-w-9 shrink-0"
          onclick={() => void playbackPreviousSong()}
        />
      {/if}
      <IconButton
        icon={mt.playing ? Pause : Play}
        label={mt.playing ? m.pause() : m.play()}
        disabled={playbackState.itemLoading || mt.duration <= 0}
        class={`!h-10 !min-h-10 !w-10 !min-w-10 shrink-0 ${
          mt.playing ? "!bg-brand-600 !text-white hover:!bg-brand-700" : ""
        }`}
        onclick={playbackPlayPause}
      />
      {#if isPlaylist}
        <IconButton
          icon={ChevronLast}
          label={m.nextSong()}
          class="!h-9 !min-h-9 !w-9 !min-w-9 shrink-0"
          onclick={() => void playbackNextSong()}
        />
        <IconButton
          icon={ListRestart}
          label={m.repeatPlaylist()}
          pressed={playbackState.playlistLoop}
          class={`!h-9 !min-h-9 !w-9 !min-w-9 shrink-0 ${
            playbackState.playlistLoop
              ? "!bg-brand-50 !text-brand-700 dark:!bg-brand-950 dark:!text-brand-200"
              : ""
          }`}
          onclick={togglePlaylistLoop}
        />
      {/if}

      <div class="grid min-w-0 flex-1 gap-1">
        <div class="flex min-w-0 items-center gap-2">
          <!-- eslint-disable svelte/no-navigation-without-resolve -- playback targets are resolved by the owning route -->
          <a
            href={item.returnHref}
            title={m.returnToPlayback()}
            class="min-w-0 flex-1 truncate text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300"
          >
            {item.title}
          </a>
          <!-- eslint-enable svelte/no-navigation-without-resolve -->
          {#if isPlaylist && queueCount > 0}
            <span
              class="shrink-0 text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400"
            >
              {queueIndex}/{queueCount}
            </span>
          {/if}
          <span
            class="hidden shrink-0 text-[11px] text-neutral-500 tabular-nums sm:inline dark:text-neutral-400"
          >
            {#if playbackState.itemLoading}
              {m.loading()}
            {:else}
              {formatTime(progress)} / {formatTime(mt.duration)}
            {/if}
          </span>
        </div>
        <input
          type="range"
          min="0"
          max={mt.duration || 0}
          step="0.05"
          value={progress}
          disabled={mt.duration <= 0}
          aria-label={m.seekTimeline()}
          class="h-2.5 w-full accent-brand-600"
          oninput={handleSeek}
        />
      </div>

      {#if isPlaylist}
        <IconButton
          icon={ListMusic}
          label={m.playlistVoices()}
          pressed={voicesOpen}
          class="!h-9 !min-h-9 !w-9 !min-w-9 shrink-0"
          onclick={() => (voicesOpen = !voicesOpen)}
        />
      {/if}
      <IconButton
        icon={X}
        label={m.stopPlayback()}
        class="!h-8 !min-h-8 !w-8 !min-w-8 shrink-0"
        onclick={() => {
          voicesOpen = false;
          stopGlobalPlayback();
        }}
      />
    </div>
    {#if playbackState.skippedSongs > 0}
      <div
        class="border-t border-amber-200 bg-amber-50 px-3 py-1 text-[11px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
        role="status"
      >
        {m.playlistSkippedSongs({ count: playbackState.skippedSongs })}
      </div>
    {/if}
  </footer>
{/if}

{#if voicesOpen && visible && isPlaylist}
  <PlaylistVoiceSettingsDrawer onClose={() => (voicesOpen = false)} />
{/if}
