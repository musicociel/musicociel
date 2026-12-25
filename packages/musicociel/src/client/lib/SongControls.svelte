<script lang="ts">
  import {
    chordNameStyleFromStorage,
    notationForChordNameStyle,
    type ChordNameStyle,
  } from "./song-layout.js";
  import CapoControl from "./CapoControl.svelte";
  import KeyTransposeControl from "./KeyTransposeControl.svelte";
  import * as m from "./paraglide/messages.js";
  import SegmentedControl from "./ui/SegmentedControl.svelte";
  import Stepper from "./ui/Stepper.svelte";

  interface Props {
    showChords: boolean;
    chordNames: ChordNameStyle;
    sourceKey?: string;
    semitones: number;
    capo: number;
    defaultCapo: number;
    fontSize: number;
    keyResetLabel: string;
    capoResetLabel: string;
    editHref?: string;
    onModeChange: (showChords: boolean) => void;
    onChordNamesChange: (chordNames: ChordNameStyle) => void;
    onTransposeChange: (semitones: number) => void;
    onCapoChange: (capo: number) => void;
    onFontSizeChange: (fontSize: number) => void;
  }

  let {
    showChords,
    chordNames,
    sourceKey,
    semitones,
    capo,
    defaultCapo,
    fontSize,
    keyResetLabel,
    capoResetLabel,
    editHref,
    onModeChange,
    onChordNamesChange,
    onTransposeChange,
    onCapoChange,
    onFontSizeChange,
  }: Props = $props();
  const modeOptions = [
    { value: "lyrics", label: m.lyrics() },
    { value: "chords", label: m.lyricsAndChords() },
  ];
</script>

<div class="grid w-full gap-1 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
  <div class="flex min-w-0 items-center justify-between gap-2 sm:contents">
    <SegmentedControl
      ariaLabel={m.displayMode()}
      options={modeOptions}
      value={showChords ? "chords" : "lyrics"}
      onChange={(value) => onModeChange(value === "chords")}
    />
    {#if editHref}
      <a
        class="inline-flex min-h-10 shrink-0 items-center rounded-lg border border-neutral-200 bg-white px-3 text-sm font-semibold text-neutral-800 shadow-sm hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
        href={editHref}
      >
        {m.edit()}
      </a>
    {/if}
  </div>
  <div class="grid min-w-0 gap-1 sm:contents">
    <div class="flex min-w-0 items-center gap-1 sm:gap-2">
      <span
        class="truncate text-[10px] font-medium leading-3 text-neutral-600 dark:text-neutral-300 sm:text-xs"
      >
        {m.key()}
      </span>
      <KeyTransposeControl
        label={m.key()}
        resetLabel={keyResetLabel}
        {sourceKey}
        value={semitones}
        defaultValue={0}
        display={notationForChordNameStyle(chordNames)}
        onChange={onTransposeChange}
      />
    </div>
    <div class="flex min-w-0 items-center gap-1 sm:gap-2">
      <span
        class="truncate text-[10px] font-medium leading-3 text-neutral-600 dark:text-neutral-300 sm:text-xs"
      >
        {m.capo()}
      </span>
      <CapoControl
        label={m.capo()}
        resetLabel={capoResetLabel}
        value={capo}
        defaultValue={defaultCapo}
        onChange={onCapoChange}
      />
    </div>
    <div class="flex min-w-0 items-center gap-1 sm:gap-2">
      <span
        class="truncate text-[10px] font-medium leading-3 text-neutral-600 dark:text-neutral-300 sm:text-xs"
      >
        {m.fontSize()}
      </span>
      <Stepper
        label={m.fontSize()}
        value={fontSize}
        min={10}
        max={40}
        step={2}
        integer
        compact
        onChange={onFontSizeChange}
      />
    </div>
    {#if showChords}
      <label class="col-span-3 flex min-w-0 items-center gap-2 sm:col-auto">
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
