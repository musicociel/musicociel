<script lang="ts">
  import { FileMusic, Guitar, MicVocal } from "@lucide/svelte";
  import * as m from "./paraglide/messages.js";

  interface Props {
    hasLyrics?: boolean;
    hasChords?: boolean;
    hasScore?: boolean;
    size?: number;
    class?: string;
  }

  let {
    hasLyrics = false,
    hasChords = false,
    hasScore = false,
    size = 13,
    class: className = "",
  }: Props = $props();
</script>

{#if hasLyrics || hasChords || hasScore}
  <span
    class={`inline-flex shrink-0 items-center gap-1 text-neutral-500 dark:text-neutral-400 ${className}`}
  >
    {#if hasLyrics}
      <span class="inline-flex" title={m.songHasLyrics()}>
        <MicVocal {size} aria-hidden="true" />
        <span class="sr-only">{m.songHasLyrics()}</span>
      </span>
    {/if}
    {#if hasChords}
      <span class="inline-flex" title={m.songHasChords()}>
        <Guitar {size} aria-hidden="true" />
        <span class="sr-only">{m.songHasChords()}</span>
      </span>
    {/if}
    {#if hasScore}
      <span class="inline-flex" title={m.songHasScore()}>
        <FileMusic {size} aria-hidden="true" />
        <span class="sr-only">{m.songHasScore()}</span>
      </span>
    {/if}
  </span>
{/if}
