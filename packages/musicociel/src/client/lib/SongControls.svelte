<script lang="ts">
  import { AArrowUp } from "@lucide/svelte";
  import {
    chordNameStyleFromStorage,
    notationForChordNameStyle,
    SCORE_ZOOM_MAX,
    SCORE_ZOOM_MIN,
    SCORE_ZOOM_STEP,
    type ChordNameStyle,
    type SongDisplayMode,
  } from "./song-layout.js";
  import CapoControl from "./CapoControl.svelte";
  import KeyTransposeControl from "./KeyTransposeControl.svelte";
  import * as m from "./paraglide/messages.js";
  import SegmentedControl from "@musicociel/ui/SegmentedControl.svelte";
  import Stepper from "@musicociel/ui/Stepper.svelte";

  interface Props {
    mode: SongDisplayMode;
    chordNames: ChordNameStyle;
    sourceKey?: string;
    semitones: number;
    capo: number;
    defaultCapo: number;
    fontSize: number;
    scoreZoom: number;
    scoreOnly: boolean;
    keyResetLabel: string;
    capoResetLabel: string;
    onModeChange: (mode: SongDisplayMode) => void;
    onChordNamesChange: (chordNames: ChordNameStyle) => void;
    onTransposeChange: (semitones: number) => void;
    onTransposeReset?: () => void;
    onCapoChange: (capo: number) => void;
    onCapoReset?: () => void;
    onFontSizeChange: (fontSize: number) => void;
    onScoreZoomChange: (scoreZoom: number) => void;
  }

  let {
    mode,
    chordNames,
    sourceKey,
    semitones,
    capo,
    defaultCapo,
    fontSize,
    scoreZoom,
    scoreOnly,
    keyResetLabel,
    capoResetLabel,
    onModeChange,
    onChordNamesChange,
    onTransposeChange,
    onTransposeReset,
    onCapoChange,
    onCapoReset,
    onFontSizeChange,
    onScoreZoomChange,
  }: Props = $props();
  const modeOptions = [
    { value: "lyrics", label: m.lyrics() },
    { value: "chords", label: m.lyricsAndChords() },
    { value: "score", label: m.score() },
  ];
  const scoreMode = $derived(mode === "score" && scoreOnly);
</script>

<div class="grid w-full gap-1 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
  <div class="flex min-w-0 items-center justify-between gap-2 sm:contents">
    <SegmentedControl
      ariaLabel={m.displayMode()}
      options={modeOptions}
      value={mode}
      onChange={(value) => onModeChange(value as SongDisplayMode)}
    />
  </div>
  <div class="flex min-w-0 flex-wrap items-center gap-0.5 sm:gap-1 sm:contents">
    <div data-stepper-group="key" class="flex shrink-0 items-center">
      <KeyTransposeControl
        label={m.key()}
        resetLabel={keyResetLabel}
        {sourceKey}
        value={semitones}
        defaultValue={0}
        display={notationForChordNameStyle(chordNames)}
        onChange={onTransposeChange}
        onReset={onTransposeReset}
      />
    </div>
    <div data-stepper-group="capo" class="flex shrink-0 items-center">
      <CapoControl
        label={m.capo()}
        resetLabel={capoResetLabel}
        value={capo}
        defaultValue={defaultCapo}
        onChange={onCapoChange}
        onReset={onCapoReset}
      />
    </div>
    <div data-stepper-group="font" class="flex shrink-0 items-center">
      <Stepper
        label={scoreMode ? m.scoreSize() : m.fontSize()}
        value={scoreMode ? scoreZoom : fontSize}
        min={scoreMode ? SCORE_ZOOM_MIN : 10}
        max={scoreMode ? SCORE_ZOOM_MAX : 40}
        step={scoreMode ? SCORE_ZOOM_STEP : 2}
        integer
        compact
        format={scoreMode ? (value) => `${value}%` : String}
        prefixIcon={AArrowUp}
        prefixLabel={scoreMode ? m.scoreSize() : m.fontSize()}
        onChange={scoreMode ? onScoreZoomChange : onFontSizeChange}
      />
    </div>
    {#if mode !== "lyrics"}
      <label class="flex min-w-0 items-center gap-2">
        <span
          class="truncate text-[10px] font-medium leading-3 text-neutral-600 dark:text-neutral-300 sm:text-xs"
        >
          {m.chordNames()}
        </span>
        <select
          aria-label={m.chordNames()}
          value={chordNames}
          onchange={(event) =>
            onChordNamesChange(
              chordNameStyleFromStorage(event.currentTarget.value),
            )}
          class="min-h-8 min-w-0 flex-1 rounded-md sm:flex-none border border-neutral-200 bg-white px-1 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 sm:w-auto"
        >
          <option value="source">{m.chordNamesSource()}</option>
          <option value="english">{m.chordNamesEnglish()}</option>
          <option value="german">{m.chordNamesGerman()}</option>
          <option value="latin">{m.chordNamesLatin()}</option>
        </select>
      </label>
    {/if}
  </div>
</div>
