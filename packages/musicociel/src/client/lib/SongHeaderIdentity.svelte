<script lang="ts">
  import type { ChordProSong } from "@musicociel/chordpro";
  import { FileCode2 } from "@lucide/svelte";
  import { labelValue } from "./label-value.js";
  import * as m from "./paraglide/messages.js";
  import SongHeaderSubline from "./SongHeaderSubline.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";

  interface Props {
    title: string;
    song?: ChordProSong | undefined;
    artist?: string | undefined;
    songKey?: string | undefined;
    capo?: number;
    inlineSong?: boolean;
    href?: string | undefined;
  }

  let {
    title,
    song,
    artist,
    songKey,
    capo = 0,
    inlineSong = false,
    href,
  }: Props = $props();

  const extra = $derived(
    [
      songKey ? labelValue(m.key(), songKey) : "",
      capo ? labelValue(m.capo(), capo) : "",
    ]
      .filter(Boolean)
      .join(" · "),
  );
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- callers pass routes resolved with $app/paths -->
<div class="song-identity min-w-0 flex-1">
  <div class="flex min-w-0 items-center gap-1.5">
    <h1
      class="min-w-0 truncate text-sm font-semibold tracking-tight md:text-base"
      {title}
    >
      {#if href}
        <a
          class="rounded-sm text-inherit no-underline hover:underline focus-visible:outline-2 focus-visible:outline-brand-500"
          {href}
        >
          {title}
        </a>
      {:else}
        {title}
      {/if}
    </h1>
    {#if inlineSong}
      <Badge variant="brand">
        <span class="inline-flex items-center gap-1">
          <FileCode2 size={11} aria-hidden="true" />
          {m.inlineSong()}
        </span>
      </Badge>
    {/if}
  </div>
  <SongHeaderSubline {song} {artist} {extra} />
</div>
