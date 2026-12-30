<script lang="ts">
  import { headerComments } from "@musicociel/chordpro";
  import type { ChordProSong } from "@musicociel/chordpro";
  import { labelValue } from "./label-value.js";
  import * as m from "./paraglide/messages.js";

  interface Props {
    song?: ChordProSong;
    artist?: string;
    songKey?: string;
    capo?: number;
    class?: string;
  }

  let {
    song,
    artist,
    songKey,
    capo = 0,
    class:
      className = "truncate text-[10px] text-neutral-500 dark:text-neutral-400",
  }: Props = $props();

  type Part = {
    text: string;
    hiddenLabel?: string;
    emphasize?: boolean;
    fixed?: boolean;
  };

  const parts = $derived.by((): Part[] => {
    const result: Part[] = [];
    if (songKey)
      result.push({
        text: songKey,
        hiddenLabel: labelValue(m.key(), ""),
        emphasize: true,
        fixed: true,
      });
    if (capo)
      result.push({
        text: String(capo),
        hiddenLabel: labelValue(m.capo(), ""),
        fixed: true,
      });
    if (song) result.push(...headerComments(song).map((text) => ({ text })));
    if (artist) result.push({ text: artist });
    return result;
  });
</script>

{#if parts.length}
  <p class={`flex min-w-0 items-baseline gap-1 font-normal ${className}`}>
    {#each parts as part, index (index)}
      {#if index > 0}<span class="shrink-0" aria-hidden="true">·</span>{/if}
      <span
        class={`${part.fixed ? "shrink-0" : "min-w-0 truncate"} ${
          part.emphasize
            ? "font-semibold text-neutral-800 dark:text-neutral-200"
            : ""
        }`}
      >
        {#if part.hiddenLabel}<span class="sr-only">
            {part.hiddenLabel}
          </span>{/if}{part.text}
      </span>
    {/each}
  </p>
{/if}
