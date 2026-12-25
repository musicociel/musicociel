<script lang="ts">
  import { headerComments } from "@musicociel/chordpro";
  import type { ChordProSong } from "@musicociel/chordpro";

  interface Props {
    song?: ChordProSong;
    artist?: string;
    extra?: string;
    class?: string;
  }

  let {
    song,
    artist,
    extra,
    class:
      className = "truncate text-[10px] text-neutral-500 dark:text-neutral-400",
  }: Props = $props();

  const subline = $derived(
    [song ? headerComments(song).join(" · ") : "", artist, extra]
      .filter(Boolean)
      .join(" · "),
  );
</script>

{#if subline}
  <p class={className}>{subline}</p>
{/if}
