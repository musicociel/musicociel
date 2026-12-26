<script lang="ts">
  import {
    Bookmark,
    Check,
    ChevronDown,
    ChevronUp,
    Download,
    Mic,
    Play,
    Square,
    Trash2,
    Upload,
    X,
  } from "@lucide/svelte";
  import {
    formatTime,
    markerTimeForSection,
    type MultitrackState,
    type RecordedTake,
    type TrackConfig,
  } from "@musicociel/multitrack";
  import * as m from "./paraglide/messages.js";
  import Button from "./ui/Button.svelte";
  import Drawer from "./ui/Drawer.svelte";
  import IconButton from "./ui/IconButton.svelte";

  export interface AudioInputOption {
    deviceId: string;
    label: string;
  }

  export interface SectionItem {
    index: number;
    label: string;
  }

  interface Props {
    open: boolean;
    state: MultitrackState;
    canRecord: boolean;
    error: string;
    audioInputs: AudioInputOption[];
    selectedDeviceId: string;
    countInBeats: number;
    latencyMs: number | undefined;
    pendingTake: RecordedTake | null;
    pendingTakeName: string;
    markMode: boolean;
    sections: SectionItem[];
    onClose: () => void;
    onRecordStart: () => void;
    onRecordStop: () => void;
    onImportFiles: (files: FileList) => void;
    onUpdateTrack: (
      id: string,
      patch: Partial<Omit<TrackConfig, "id">>,
    ) => void;
    onDeleteTrack: (id: string) => void;
    onDownloadTrack: (id: string) => void;
    onPreviewTake: () => void;
    onSaveTake: () => void;
    onDiscardTake: () => void;
    onPendingTakeNameChange: (name: string) => void;
    onDeviceChange: (deviceId: string) => void;
    onCountInChange: (beats: number) => void;
    onLatencyChange: (ms: number | undefined) => void;
    onToggleMarkMode: () => void;
    onSetSectionMarkerNow: (section: number) => void;
    onClearSectionMarker: (section: number) => void;
    onJumpToMarker: (time: number) => void;
  }

  let {
    open,
    state: mt,
    canRecord,
    error,
    audioInputs,
    selectedDeviceId,
    countInBeats,
    latencyMs,
    pendingTake,
    pendingTakeName,
    markMode,
    sections,
    onClose,
    onRecordStart,
    onRecordStop,
    onImportFiles,
    onUpdateTrack,
    onDeleteTrack,
    onDownloadTrack,
    onPreviewTake,
    onSaveTake,
    onDiscardTake,
    onPendingTakeNameChange,
    onDeviceChange,
    onCountInChange,
    onLatencyChange,
    onToggleMarkMode,
    onSetSectionMarkerNow,
    onClearSectionMarker,
    onJumpToMarker,
  }: Props = $props();

  let fileInput: HTMLInputElement | undefined = $state();
  let expandedTracks = $state<Record<string, boolean>>({});
  const sectionRows = $derived(
    sections.map((section) => ({
      ...section,
      time: markerTimeForSection(mt.markers, section.index),
    })),
  );

  function toggleTrackExpanded(id: string) {
    expandedTracks = { ...expandedTracks, [id]: !expandedTracks[id] };
  }

  function handleFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      onImportFiles(input.files);
      input.value = "";
    }
  }

  function formatPan(pan: number): string {
    if (Math.abs(pan) < 0.03) return "C";
    const pct = Math.round(Math.abs(pan) * 100);
    return pan < 0 ? `L${pct}` : `R${pct}`;
  }

  function handleLatencyInput(event: Event) {
    const raw = (event.currentTarget as HTMLInputElement).value.trim();
    if (!raw) {
      onLatencyChange(undefined);
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      onLatencyChange(Math.max(-500, Math.min(500, Math.round(parsed))));
    }
  }
</script>

<Drawer {open} title={m.mixer()} {onClose} id="rehearsal-drawer">
  <div class="grid gap-4">
    <div class="flex flex-wrap items-center gap-2">
      {#if mt.recording || mt.countingIn}
        <Button size="sm" variant="danger" icon={Square} onclick={onRecordStop}>
          {m.stopRecording()}
        </Button>
      {:else}
        <Button
          size="sm"
          variant="danger"
          icon={Mic}
          disabled={!canRecord}
          title={canRecord ? m.record() : m.microphoneNeedsHttps()}
          onclick={onRecordStart}
        >
          {m.record()}
        </Button>
      {/if}

      <Button
        size="sm"
        variant="secondary"
        icon={Upload}
        disabled={mt.recording || mt.countingIn}
        onclick={() => fileInput?.click()}
      >
        {m.importAudio()}
      </Button>
      <input
        bind:this={fileInput}
        type="file"
        accept="audio/*"
        multiple
        class="hidden"
        onchange={handleFileChange}
      />
    </div>

    {#if !canRecord}
      <p
        class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
      >
        {m.microphoneNeedsHttps()}
      </p>
    {/if}

    {#if error}
      <p
        class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
        role="alert"
      >
        {error}
      </p>
    {/if}

    {#if pendingTake}
      <section
        class="grid gap-2.5 rounded-xl border border-brand-200 bg-brand-50/60 p-3 dark:border-brand-800 dark:bg-brand-950/30"
        data-pending-take-card
      >
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-sm font-semibold text-neutral-900 dark:text-white">
            {m.recordedTake()}
          </h3>
          <span
            class="text-xs text-neutral-600 tabular-nums dark:text-neutral-300"
          >
            {formatTime(pendingTake.duration)}
          </span>
        </div>
        <input
          type="text"
          value={pendingTakeName}
          aria-label={m.trackName()}
          class="w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          oninput={(event) =>
            onPendingTakeNameChange(
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={mt.previewing ? Square : Play}
            onclick={onPreviewTake}
          >
            {mt.previewing ? m.stopPreview() : m.previewTake()}
          </Button>
          <Button size="sm" variant="primary" icon={Check} onclick={onSaveTake}>
            {m.saveTake()}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={Trash2}
            onclick={onDiscardTake}
          >
            {m.discardTake()}
          </Button>
        </div>
      </section>
    {/if}

    <section class="grid gap-2" aria-label={m.tracks()}>
      {#if mt.tracks.length === 0}
        <p class="text-sm text-neutral-600 dark:text-neutral-400">
          {m.noTracksYet()}
        </p>
      {:else}
        {#each mt.tracks as track (track.id)}
          <div
            class="grid gap-2 rounded-xl border border-neutral-200 bg-neutral-50/70 p-2.5 dark:border-neutral-800 dark:bg-neutral-950/50"
            data-track-row={track.id}
          >
            <div class="flex items-center gap-1.5">
              <input
                type="text"
                value={track.name}
                aria-label={m.trackName()}
                class="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm font-medium text-neutral-900 hover:border-neutral-300 focus:border-brand-500 focus:bg-white dark:text-neutral-100 dark:hover:border-neutral-700 dark:focus:bg-neutral-900"
                onchange={(event) =>
                  onUpdateTrack(track.id, {
                    name: (event.currentTarget as HTMLInputElement).value,
                  })}
              />
              <button
                type="button"
                aria-label={`${m.mute()} ${track.name}`}
                aria-pressed={track.mute}
                onclick={() => onUpdateTrack(track.id, { mute: !track.mute })}
                class={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-xs font-bold transition-colors ${
                  track.mute
                    ? "border-rose-600 bg-rose-600 text-white"
                    : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
                }`}
              >
                M
              </button>
              <button
                type="button"
                aria-label={`${m.solo()} ${track.name}`}
                aria-pressed={track.solo}
                onclick={() => onUpdateTrack(track.id, { solo: !track.solo })}
                class={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-xs font-bold transition-colors ${
                  track.solo
                    ? "border-amber-500 bg-amber-500 text-white"
                    : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
                }`}
              >
                S
              </button>
              <IconButton
                icon={expandedTracks[track.id] ? ChevronUp : ChevronDown}
                label={m.trackDetails()}
                expanded={Boolean(expandedTracks[track.id])}
                class="!h-8 !min-h-8 !w-8 !min-w-8 shrink-0"
                onclick={() => toggleTrackExpanded(track.id)}
              />
            </div>

            <div class="flex items-center gap-2">
              <input
                type="range"
                min="0"
                max="1.5"
                step="0.02"
                value={track.gain}
                aria-label={`${m.volume()} ${track.name}`}
                class="h-5 min-w-0 flex-1 accent-brand-600"
                oninput={(event) =>
                  onUpdateTrack(track.id, {
                    gain: Number(
                      (event.currentTarget as HTMLInputElement).value,
                    ),
                  })}
              />
              <span
                class="w-10 shrink-0 text-right text-xs text-neutral-600 tabular-nums dark:text-neutral-400"
              >
                {Math.round(track.gain * 100)}%
              </span>
            </div>

            {#if track.error}
              <p class="text-xs text-rose-600 dark:text-rose-400">
                {track.error}
              </p>
            {/if}

            {#if expandedTracks[track.id]}
              <div
                class="grid gap-2.5 border-t border-neutral-200 pt-2 text-xs dark:border-neutral-800"
              >
                <div class="flex items-center gap-2">
                  <span
                    class="w-14 shrink-0 text-neutral-600 dark:text-neutral-400"
                  >
                    {m.pan()}
                  </span>
                  <input
                    type="range"
                    min="-1"
                    max="1"
                    step="0.05"
                    value={track.pan}
                    aria-label={`${m.pan()} ${track.name}`}
                    class="h-5 min-w-0 flex-1 accent-brand-600"
                    oninput={(event) =>
                      onUpdateTrack(track.id, {
                        pan: Number(
                          (event.currentTarget as HTMLInputElement).value,
                        ),
                      })}
                  />
                  <span class="w-10 shrink-0 text-right tabular-nums">
                    {formatPan(track.pan)}
                  </span>
                </div>

                <div class="flex items-center gap-2">
                  <span
                    class="w-20 shrink-0 text-neutral-600 dark:text-neutral-400"
                  >
                    {m.offsetMs()}
                  </span>
                  <button
                    type="button"
                    class="rounded-md border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                    onclick={() =>
                      onUpdateTrack(track.id, {
                        offset: Math.round((track.offset - 0.01) * 1000) / 1000,
                      })}
                  >
                    −10
                  </button>
                  <input
                    type="number"
                    step="10"
                    value={Math.round(track.offset * 1000)}
                    aria-label={`${m.offsetMs()} ${track.name}`}
                    class="w-20 rounded-md border border-neutral-300 bg-white px-2 py-1 text-right tabular-nums dark:border-neutral-700 dark:bg-neutral-900"
                    onchange={(event) => {
                      const ms = Number(
                        (event.currentTarget as HTMLInputElement).value,
                      );
                      if (Number.isFinite(ms)) {
                        onUpdateTrack(track.id, { offset: ms / 1000 });
                      }
                    }}
                  />
                  <button
                    type="button"
                    class="rounded-md border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                    onclick={() =>
                      onUpdateTrack(track.id, {
                        offset: Math.round((track.offset + 0.01) * 1000) / 1000,
                      })}
                  >
                    +10
                  </button>
                </div>

                <div class="flex items-center justify-between pt-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Download}
                    class="!min-h-8 !px-2 !text-xs"
                    onclick={() => onDownloadTrack(track.id)}
                  >
                    {m.exportTrack()}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    class="!min-h-8 !px-2 !text-xs text-rose-600 dark:text-rose-400"
                    onclick={() => onDeleteTrack(track.id)}
                  >
                    {m.deleteTrack()}
                  </Button>
                </div>
              </div>
            {/if}
          </div>
        {/each}
      {/if}
    </section>

    <details
      class="rounded-xl border border-neutral-200 px-3 py-2 dark:border-neutral-800"
    >
      <summary
        class="text-sm font-medium text-neutral-800 dark:text-neutral-200"
      >
        {m.recordingOptions()}
      </summary>
      <div class="mt-3 grid gap-3 text-xs">
        {#if audioInputs.length > 0}
          <label class="grid gap-1">
            <span class="text-neutral-600 dark:text-neutral-400">
              {m.microphone()}
            </span>
            <select
              value={selectedDeviceId}
              class="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
              onchange={(event) =>
                onDeviceChange(
                  (event.currentTarget as HTMLSelectElement).value,
                )}
            >
              <option value="">{m.defaultMicrophone()}</option>
              {#each audioInputs as input (input.deviceId)}
                <option value={input.deviceId}>{input.label}</option>
              {/each}
            </select>
          </label>
        {/if}

        <label class="grid gap-1">
          <span class="text-neutral-600 dark:text-neutral-400">
            {m.countIn()}
          </span>
          <select
            value={String(countInBeats)}
            class="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            onchange={(event) =>
              onCountInChange(
                Number((event.currentTarget as HTMLSelectElement).value),
              )}
          >
            <option value="0">{m.countInOff()}</option>
            <option value="3">{m.countInBeats({ beats: 3 })}</option>
            <option value="4">{m.countInBeats({ beats: 4 })}</option>
          </select>
        </label>

        <label class="grid gap-1">
          <span class="text-neutral-600 dark:text-neutral-400">
            {m.latencyCompensation()}
          </span>
          <input
            type="number"
            step="5"
            min="-500"
            max="500"
            placeholder="auto"
            value={latencyMs ?? ""}
            class="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-neutral-700 dark:bg-neutral-900"
            onchange={handleLatencyInput}
          />
        </label>

        <p class="text-neutral-500 dark:text-neutral-400">
          {m.headphonesTip()}
        </p>
      </div>
    </details>

    {#if sections.length > 0}
      <details
        class="rounded-xl border border-neutral-200 px-3 py-2 dark:border-neutral-800"
        open={mt.markers.length > 0 || markMode}
      >
        <summary
          class="text-sm font-medium text-neutral-800 dark:text-neutral-200"
        >
          {m.markers()} ({mt.markers.length}/{sections.length})
        </summary>
        <div class="mt-3 grid gap-2">
          <Button
            size="sm"
            variant={markMode ? "primary" : "secondary"}
            icon={Bookmark}
            onclick={() => {
              onToggleMarkMode();
              if (!markMode) onClose();
            }}
          >
            {m.markMode()}
          </Button>
          <div class="grid gap-1">
            {#each sectionRows as section (section.index)}
              <div
                class="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800/60"
              >
                <button
                  type="button"
                  disabled={section.time === undefined}
                  onclick={() =>
                    section.time !== undefined && onJumpToMarker(section.time)}
                  class="flex min-w-0 flex-1 items-center justify-between gap-2 text-left disabled:opacity-60"
                >
                  <span
                    class="truncate font-medium text-neutral-800 dark:text-neutral-200"
                  >
                    {section.label}
                  </span>
                  <span
                    class="shrink-0 tabular-nums text-neutral-500 dark:text-neutral-400"
                  >
                    {section.time !== undefined
                      ? formatTime(section.time)
                      : "—"}
                  </span>
                </button>
                <IconButton
                  icon={Bookmark}
                  label={m.setMarkerNow()}
                  class="!h-7 !min-h-7 !w-7 !min-w-7 shrink-0"
                  onclick={() => onSetSectionMarkerNow(section.index)}
                />
                {#if section.time !== undefined}
                  <IconButton
                    icon={X}
                    label={m.clearMarker()}
                    class="!h-7 !min-h-7 !w-7 !min-w-7 shrink-0"
                    onclick={() => onClearSectionMarker(section.index)}
                  />
                {/if}
              </div>
            {/each}
          </div>
        </div>
      </details>
    {/if}

    <p class="text-xs text-neutral-500 dark:text-neutral-400">
      {m.localOnlyNotice()}
    </p>
  </div>
</Drawer>
