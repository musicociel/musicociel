<script lang="ts">
  import type { ChordProSong } from "@musicociel/chordpro";
  import { FileCode2 } from "@lucide/svelte";
  import * as m from "./paraglide/messages.js";
  import SongHeaderSubline from "./SongHeaderSubline.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";

  interface Props {
    title: string;
    song?: ChordProSong;
    artist?: string;
    songKey?: string | undefined;
    capo?: number;
    inlineSong?: boolean;
    onOpenMetadata?: (() => void) | undefined;
  }

  let {
    title,
    song,
    artist,
    songKey,
    capo = 0,
    inlineSong = false,
    onOpenMetadata,
  }: Props = $props();

  const metadataLabel = $derived(`${m.songMetadata()} — ${title}`);
</script>

{#snippet inlineBadge()}
  {#if inlineSong}
    <Badge variant="brand">
      <span class="inline-flex items-center gap-1">
        <FileCode2 size={11} aria-hidden="true" />
        {m.inlineSong()}
      </span>
    </Badge>
  {/if}
{/snippet}

{#snippet heading()}
  <div class="flex min-w-0 items-center gap-1.5">
    <h1
      class="min-w-0 truncate text-sm font-semibold tracking-tight md:text-base"
      {title}
    >
      {title}
    </h1>
    {@render inlineBadge()}
  </div>
{/snippet}

<div class="song-identity min-w-0 flex-1">
  {#if onOpenMetadata}
    <div
      class="group relative w-fit min-w-0 max-w-full rounded-md py-0.5 hover:bg-neutral-100 dark:hover:bg-neutral-800"
    >
      {@render heading()}
      <SongHeaderSubline {song} {artist} {songKey} {capo} />
      <button
        type="button"
        class="absolute inset-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-brand-500"
        aria-label={metadataLabel}
        title={metadataLabel}
        onclick={onOpenMetadata}
      ></button>
    </div>
  {:else}
    {@render heading()}
    <SongHeaderSubline {song} {artist} {songKey} {capo} />
  {/if}
</div>
