<script lang="ts">
  import { Check, X } from "@lucide/svelte";
  import {
    playbackState,
    setPlaylistVoiceMode,
    togglePlaylistVoiceSelection,
    updatePlaylistVoiceRow,
  } from "./playback-controller.svelte.js";
  import * as m from "./paraglide/messages.js";
  import Button from "@musicociel/ui/Button.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  interface Props {
    onClose: () => void;
  }

  let { onClose }: Props = $props();

  const settings = $derived(playbackState.voiceSettings);
  const voices = $derived(playbackState.playlistVoices);

  function voiceRow(name: string) {
    return settings.voices[name];
  }

  function voiceSelected(name: string): boolean {
    return settings.selectedVoices.includes(name);
  }

  function modeButtonClass(active: boolean): string {
    return `min-h-9 flex-1 rounded-lg border px-2 text-xs font-semibold transition-colors ${
      active
        ? "border-brand-600 bg-brand-600 text-white"
        : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
    }`;
  }
</script>

<div
  class="fixed inset-x-2 bottom-16 z-50 mx-auto max-w-xl rounded-xl border border-neutral-200 bg-white p-3 shadow-2xl dark:border-neutral-700 dark:bg-neutral-900"
  data-playlist-voice-settings
  role="dialog"
  aria-label={m.playlistVoices()}
>
  <div class="mb-2 flex items-center justify-between gap-2">
    <h2 class="truncate text-sm font-semibold">{m.playlistVoices()}</h2>
    <IconButton
      icon={X}
      label={m.close()}
      class="!h-8 !min-h-8 !w-8 !min-w-8"
      onclick={onClose}
    />
  </div>

  <div class="mb-3 flex gap-1.5" role="group" aria-label={m.playlistVoices()}>
    <button
      type="button"
      class={modeButtonClass(settings.mode === "all")}
      onclick={() => setPlaylistVoiceMode("all")}
    >
      {m.allVoices()}
    </button>
    <button
      type="button"
      class={modeButtonClass(settings.mode === "mine")}
      onclick={() => setPlaylistVoiceMode("mine")}
    >
      {m.myVoiceOnly()}
    </button>
    <button
      type="button"
      class={modeButtonClass(settings.mode === "others")}
      onclick={() => setPlaylistVoiceMode("others")}
    >
      {m.withoutMyVoice()}
    </button>
  </div>

  {#if voices.length}
    <div class="grid max-h-[45dvh] gap-2 overflow-y-auto pr-1">
      {#each voices as voice (voice)}
        <div
          class="rounded-lg border border-neutral-200 px-2 py-2 dark:border-neutral-800"
          data-playlist-voice-row={voice}
        >
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              aria-pressed={voiceSelected(voice)}
              title={m.myVoice()}
              onclick={() => togglePlaylistVoiceSelection(voice)}
              class={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
                voiceSelected(voice)
                  ? "border-brand-600 bg-brand-600 text-white"
                  : "border-neutral-300 text-transparent hover:border-brand-500 dark:border-neutral-700"
              }`}
            >
              <Check size={15} strokeWidth={2.5} aria-hidden="true" />
            </button>
            <span class="min-w-0 flex-1 truncate text-sm font-medium">
              {voice}
            </span>
            <button
              type="button"
              aria-label={`${m.mute()} ${voice}`}
              aria-pressed={voiceRow(voice)?.mute === true}
              onclick={() =>
                updatePlaylistVoiceRow(voice, {
                  mute: !(voiceRow(voice)?.mute === true),
                })}
              class={`h-7 w-7 rounded-md text-[11px] font-bold ${
                voiceRow(voice)?.mute
                  ? "bg-amber-500 text-white"
                  : "border border-neutral-300 text-neutral-700 dark:border-neutral-700 dark:text-neutral-200"
              }`}
            >
              {m.muteShort()}
            </button>
            <button
              type="button"
              aria-label={`${m.solo()} ${voice}`}
              aria-pressed={voiceRow(voice)?.solo === true}
              onclick={() =>
                updatePlaylistVoiceRow(voice, {
                  solo: !(voiceRow(voice)?.solo === true),
                })}
              class={`h-7 w-7 rounded-md text-[11px] font-bold ${
                voiceRow(voice)?.solo
                  ? "bg-brand-600 text-white"
                  : "border border-neutral-300 text-neutral-700 dark:border-neutral-700 dark:text-neutral-200"
              }`}
            >
              {m.soloShort()}
            </button>
          </div>
          <div class="mt-1.5 flex items-center gap-2 pl-9">
            <input
              type="range"
              min="0"
              max="1.5"
              step="0.02"
              value={voiceRow(voice)?.gain ?? 1}
              aria-label={`${m.volume()} ${voice}`}
              class="h-1.5 min-w-0 flex-1 accent-brand-600"
              oninput={(event) =>
                updatePlaylistVoiceRow(voice, {
                  gain: Number((event.currentTarget as HTMLInputElement).value),
                })}
            />
            <span
              class="w-9 text-right font-mono text-[10px] text-neutral-500 tabular-nums dark:text-neutral-400"
            >
              {Math.round((voiceRow(voice)?.gain ?? 1) * 100)}%
            </span>
          </div>
        </div>
      {/each}
    </div>
  {:else}
    <p class="py-3 text-center text-sm text-neutral-500 dark:text-neutral-400">
      {m.noPlaylistVoices()}
    </p>
  {/if}

  <div class="mt-3 flex justify-end">
    <Button size="sm" variant="secondary" onclick={onClose}>
      {m.close()}
    </Button>
  </div>
</div>
