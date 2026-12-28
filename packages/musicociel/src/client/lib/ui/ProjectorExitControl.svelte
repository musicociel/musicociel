<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Maximize, Minimize, Settings } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { fullscreen } from "#lib/fullscreen.svelte";
  import * as m from "#lib/paraglide/messages.js";

  let { onSettings }: { onSettings?: () => void } = $props();
  let visible = $state(false);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function reveal() {
    visible = true;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      visible = false;
      hideTimer = undefined;
    }, 3000);
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    void goto(resolve("/"));
  }

  onMount(() => {
    const unwatchFullscreen = fullscreen.watch();
    window.addEventListener("pointermove", reveal);
    window.addEventListener("pointerdown", reveal);
    window.addEventListener("keydown", handleKeydown);
    return () => {
      unwatchFullscreen();
      window.removeEventListener("pointermove", reveal);
      window.removeEventListener("pointerdown", reveal);
      window.removeEventListener("keydown", handleKeydown);
      if (hideTimer) clearTimeout(hideTimer);
    };
  });
</script>

{#if visible}
  <div class="fixed right-5 top-5 z-20 flex items-center gap-2">
    {#if onSettings}
      <button
        type="button"
        class="rounded-md border border-white/10 bg-black/40 p-2 text-white/70 shadow-sm backdrop-blur hover:bg-black/65 hover:text-white focus-visible:outline-2 focus-visible:outline-brand-400"
        aria-label={m.projectorSettings()}
        title={m.projectorSettings()}
        onclick={onSettings}
      >
        <Settings size={18} aria-hidden="true" />
      </button>
    {/if}
    {#if fullscreen.supported}
      <button
        type="button"
        class="rounded-md border border-white/10 bg-black/40 p-2 text-white/70 shadow-sm backdrop-blur hover:bg-black/65 hover:text-white focus-visible:outline-2 focus-visible:outline-brand-400"
        aria-label={fullscreen.active ? m.exitFullscreen() : m.fullscreen()}
        title={fullscreen.active ? m.exitFullscreen() : m.fullscreen()}
        onclick={() => void fullscreen.toggle()}
      >
        {#if fullscreen.active}
          <Minimize size={18} aria-hidden="true" />
        {:else}
          <Maximize size={18} aria-hidden="true" />
        {/if}
      </button>
    {/if}
    <button
      type="button"
      class="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-xs text-white/55 shadow-sm backdrop-blur transition-colors hover:bg-black/65 hover:text-white/90 focus-visible:outline-2 focus-visible:outline-brand-400"
      onclick={() => void goto(resolve("/"))}
    >
      {m.exitProjector()}
    </button>
  </div>
{/if}
