<script lang="ts">
  import { X } from "@lucide/svelte";
  import { capoFromInput } from "#lib/capo";
  import {
    clampKeyTranspose,
    defaultSongFontSize,
    SCORE_ZOOM_DEFAULT,
    scoreZoomFromStorage,
    songFontSizeFromStorage,
    type ChordNameStyle,
    type SongDisplayMode,
  } from "#lib/song-layout";
  import { storeChordNameStyle } from "#lib/chord-style";
  import * as m from "#lib/paraglide/messages.js";
  import SongControls from "#lib/SongControls.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  interface Props {
    displayMode: SongDisplayMode;
    chordNames: ChordNameStyle;
    transpose: number;
    capo: number;
    fontSize: number;
    scoreZoom: number;
    scoreOnly: boolean;
    sourceKey: string | undefined;
    defaultCapo: number;
    onClose: () => void;
  }

  let {
    displayMode = $bindable(),
    chordNames = $bindable(),
    transpose = $bindable(),
    capo = $bindable(),
    fontSize = $bindable(),
    scoreZoom = $bindable(),
    scoreOnly,
    sourceKey,
    defaultCapo,
    onClose,
  }: Props = $props();
</script>

<div
  class="shrink-0 border-b border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900"
>
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0 flex-1">
      <SongControls
        mode={displayMode}
        {chordNames}
        {sourceKey}
        semitones={transpose}
        {capo}
        {defaultCapo}
        {fontSize}
        {scoreZoom}
        {scoreOnly}
        keyResetLabel={m.resetSongKey()}
        capoResetLabel={m.resetSongCapo()}
        onModeChange={(value) => {
          displayMode = value;
          localStorage.setItem("musicociel.songMode", value);
        }}
        onChordNamesChange={(value) => {
          chordNames = value;
          storeChordNameStyle(value);
        }}
        onTransposeChange={(value) => (transpose = clampKeyTranspose(value))}
        onTransposeReset={() => (transpose = 0)}
        onCapoChange={(value) => (capo = capoFromInput(String(value)) ?? 0)}
        onCapoReset={() => (capo = defaultCapo)}
        onFontSizeChange={(value) => {
          fontSize = songFontSizeFromStorage(
            String(value),
            defaultSongFontSize(window.innerWidth),
          );
          localStorage.setItem("musicociel.fontSize", String(fontSize));
        }}
        onScoreZoomChange={(value) => {
          scoreZoom = scoreZoomFromStorage(String(value), SCORE_ZOOM_DEFAULT);
          localStorage.setItem("musicociel.scoreZoom", String(scoreZoom));
        }}
      />
    </div>
    <IconButton
      icon={X}
      label={m.hideDisplaySettings()}
      class="h-8 min-h-8 w-8 min-w-8 shrink-0"
      onclick={onClose}
    />
  </div>
</div>
