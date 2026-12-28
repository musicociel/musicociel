<script lang="ts">
  import type { parseSong } from "../../../core/index.js";
  import * as m from "#lib/paraglide/messages.js";
  import SongText from "#lib/SongText.svelte";
  import { storedChordNameStyle } from "#lib/chord-style";
  import { notationForChordNameStyle } from "#lib/song-layout";
  import type { ObsOptions } from "../projector-options.js";

  interface Props {
    song?: ReturnType<typeof parseSong>;
    maxLines?: number;
    section?: number;
    options: ObsOptions;
    connected: boolean;
  }

  let { song, maxLines, section, options, connected }: Props = $props();
</script>

<div
  class={`obs-overlay ${options.layout === "lower" ? "obs-lower" : "obs-full"} ${options.align === "left" ? "obs-left" : ""} ${options.outline ? "obs-outline" : ""}`}
  style={`--obs-color: ${options.color}`}
>
  {#if options.status && !connected}
    <span class="obs-status" role="status" aria-label={m.disconnected()}></span>
  {/if}
  {#if song && section !== undefined}
    <SongText
      {song}
      {maxLines}
      onlySection={section}
      showChords={options.chords}
      displayNotation={notationForChordNameStyle(storedChordNameStyle())}
      fontSize={options.size}
      autoFit
      showCommentSections
    />
  {/if}
</div>

<style>
  .obs-overlay {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--obs-color);
    background: transparent;
    pointer-events: none;
  }

  .obs-overlay.obs-lower {
    top: 66.666%;
    bottom: auto;
    height: 33.334%;
  }

  .obs-overlay.obs-full {
    height: 100%;
  }

  .obs-overlay.obs-left {
    text-align: left;
  }

  .obs-status {
    position: fixed;
    top: 8px;
    right: 8px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #f43f5e;
  }

  :global(.obs-overlay .reader) {
    display: flex;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    padding: 0 5vw;
    column-width: auto;
    column-count: 1;
    column-gap: 0;
  }

  :global(.obs-overlay.obs-full .reader) {
    padding-block: 5vh;
  }

  :global(.obs-overlay .song-section) {
    width: 100%;
    margin: 0;
    padding: 0;
    color: var(--obs-color);
    text-align: inherit;
  }

  :global(.obs-overlay .song-section h2) {
    display: none;
  }

  :global(.obs-overlay.obs-outline .song-line) {
    -webkit-text-stroke: 1px #000;
    text-shadow:
      0 2px 4px #000,
      0 0 8px #000;
  }
</style>
