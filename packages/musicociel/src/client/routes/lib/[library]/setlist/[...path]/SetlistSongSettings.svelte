<script lang="ts">
  import { X } from "@lucide/svelte";
  import { capoFromInput } from "#lib/capo";
  import {
    clampKeyTranspose,
    defaultSongFontSize,
    songFontSizeFromStorage,
    type ChordNameStyle,
  } from "#lib/song-layout";
  import { storeChordNameStyle } from "#lib/chord-style";
  import * as m from "#lib/paraglide/messages.js";
  import SongControls from "#lib/SongControls.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  interface Props {
    showChords: boolean;
    chordNames: ChordNameStyle;
    transpose: number;
    capo: number;
    fontSize: number;
    sourceKey: string | undefined;
    defaultCapo: number;
    editHref: string | undefined;
    onClose: () => void;
  }

  let {
    showChords = $bindable(),
    chordNames = $bindable(),
    transpose = $bindable(),
    capo = $bindable(),
    fontSize = $bindable(),
    sourceKey,
    defaultCapo,
    editHref,
    onClose,
  }: Props = $props();
</script>

<div
  class="shrink-0 border-b border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900"
>
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0 flex-1">
      <SongControls
        {showChords}
        {chordNames}
        {sourceKey}
        semitones={transpose}
        {capo}
        {defaultCapo}
        {fontSize}
        keyResetLabel={m.resetSongKey()}
        capoResetLabel={m.resetSongCapo()}
        {editHref}
        onModeChange={(value) => {
          showChords = value;
          localStorage.setItem(
            "musicociel.songMode",
            value ? "chords" : "lyrics",
          );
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
