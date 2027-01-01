<script lang="ts">
  import { FileMusic, Guitar, MicVocal } from "@lucide/svelte";
  import * as m from "./paraglide/messages.js";

  interface Props {
    hasLyrics?: boolean;
    hasChords?: boolean;
    hasScore?: boolean;
    voiceCount?: number;
    size?: number;
    class?: string;
  }

  let {
    hasLyrics = false,
    hasChords = false,
    hasScore = false,
    voiceCount,
    size = 15,
    class: className = "",
  }: Props = $props();

  const scoreVoiceTitle = $derived(
    voiceCount !== undefined ? m.scoreVoices({ count: voiceCount }) : "",
  );
</script>

{#if hasLyrics || hasChords || hasScore}
  <span
    class={`inline-flex shrink-0 items-center gap-1 text-neutral-600 dark:text-neutral-300 ${className}`}
  >
    {#if hasLyrics}
      <span class="inline-flex" title={m.songHasLyrics()}>
        <MicVocal {size} strokeWidth={2.2} aria-hidden="true" />
        <span class="sr-only">{m.songHasLyrics()}</span>
      </span>
    {/if}
    {#if hasChords}
      <span class="inline-flex" title={m.songHasChords()}>
        <Guitar {size} strokeWidth={2.2} aria-hidden="true" />
        <span class="sr-only">{m.songHasChords()}</span>
      </span>
    {/if}
    {#if hasScore}
      <span class="inline-flex items-center gap-0.5">
        <span class="inline-flex" title={m.songHasScore()}>
          <FileMusic {size} strokeWidth={2.2} aria-hidden="true" />
          <span class="sr-only">{m.songHasScore()}</span>
        </span>
        {#if voiceCount !== undefined}
          <span class="inline-flex" title={scoreVoiceTitle}>
            <span
              class="text-[10px] font-semibold leading-none"
              aria-hidden="true"
            >
              ×{voiceCount}
            </span>
            <span class="sr-only">{scoreVoiceTitle}</span>
          </span>
        {/if}
      </span>
    {/if}
  </span>
{/if}
