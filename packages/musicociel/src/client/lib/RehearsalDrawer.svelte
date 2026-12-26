<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    ArrowLeft,
    Bookmark,
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Download,
    Headphones,
    Mic,
    Pause,
    Play,
    Repeat,
    RotateCcw,
    Settings2,
    SkipBack,
    Square,
    Trash2,
    Upload,
    X,
    ZoomIn,
    ZoomOut,
  } from "@lucide/svelte";
  import {
    clampOffset,
    computeRulerStep,
    effectiveTrackGains,
    formatTime,
    formatTimePrecise,
    markerTimeForSection,
    type MultitrackState,
    type RecordedTake,
    type SpatialMode,
    type TrackConfig,
    type TrackState,
  } from "@musicociel/multitrack";
  import * as m from "./paraglide/messages.js";
  import Button from "./ui/Button.svelte";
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
    songTitle?: string;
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
    loopDraftStart: number | null;
    sections: SectionItem[];
    onClose: () => void;
    onPlayPause: () => void;
    onSeek: (time: number) => void;
    onReturnToStart: () => void;
    onLoopClick: () => void;
    onSpatialModeChange: (mode: SpatialMode) => void;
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
    onLatencyChange: (latencyMs: number | undefined) => void;
    onToggleMarkMode: () => void;
    onSetSectionMarkerNow: (section: number) => void;
    onClearSectionMarker: (section: number) => void;
    onJumpToMarker: (time: number) => void;
  }

  let {
    open,
    songTitle = "",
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
    loopDraftStart,
    sections,
    onClose,
    onPlayPause,
    onSeek,
    onReturnToStart,
    onLoopClick,
    onSpatialModeChange,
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

  const TRACK_PALETTE = [
    {
      accent: "bg-brand-500",
      clip: "border-brand-500/70 bg-brand-500/15 dark:bg-brand-500/20",
      header: "bg-brand-500/20 text-brand-900 dark:text-brand-100",
      wave: "text-brand-600 dark:text-brand-300",
    },
    {
      accent: "bg-sky-500",
      clip: "border-sky-500/70 bg-sky-500/15 dark:bg-sky-500/20",
      header: "bg-sky-500/20 text-sky-900 dark:text-sky-100",
      wave: "text-sky-600 dark:text-sky-300",
    },
    {
      accent: "bg-emerald-500",
      clip: "border-emerald-500/70 bg-emerald-500/15 dark:bg-emerald-500/20",
      header: "bg-emerald-500/20 text-emerald-900 dark:text-emerald-100",
      wave: "text-emerald-600 dark:text-emerald-300",
    },
    {
      accent: "bg-amber-500",
      clip: "border-amber-500/70 bg-amber-500/15 dark:bg-amber-500/20",
      header: "bg-amber-500/20 text-amber-900 dark:text-amber-100",
      wave: "text-amber-600 dark:text-amber-300",
    },
    {
      accent: "bg-rose-500",
      clip: "border-rose-500/70 bg-rose-500/15 dark:bg-rose-500/20",
      header: "bg-rose-500/20 text-rose-900 dark:text-rose-100",
      wave: "text-rose-600 dark:text-rose-300",
    },
    {
      accent: "bg-indigo-500",
      clip: "border-indigo-500/70 bg-indigo-500/15 dark:bg-indigo-500/20",
      header: "bg-indigo-500/20 text-indigo-900 dark:text-indigo-100",
      wave: "text-indigo-600 dark:text-indigo-300",
    },
  ] as const;

  const MIN_PX_PER_SEC = 12;
  const MAX_PX_PER_SEC = 400;

  let fileInput: HTMLInputElement | undefined = $state();
  let scrollContainer: HTMLDivElement | undefined = $state();
  let expandedTracks = $state<Record<string, boolean>>({});
  let recordingPanelOpen = $state(false);
  let markersPanelOpen = $state(false);
  let pxPerSec = $state(80);
  let draggingTrackId = $state<string | null>(null);
  let dragStartX = 0;
  let dragStartOffset = 0;
  let dragLiveOffset = $state<number | null>(null);
  let scrubbingRuler = false;

  const sectionRows = $derived(
    sections.map((section) => ({
      ...section,
      time: markerTimeForSection(mt.markers, section.index),
    })),
  );

  const effectiveGains = $derived(effectiveTrackGains(mt.tracks));

  const trackRows = $derived(
    mt.tracks.map((track, index) => ({
      track,
      palette: TRACK_PALETTE[index % TRACK_PALETTE.length]!,
      audible: (effectiveGains.get(track.id) ?? 0) > 0,
      clipLeftPx: track.offset * pxPerSec,
      clipWidthPx: Math.max(24, track.duration * pxPerSec),
    })),
  );

  const timelineSeconds = $derived(
    Math.max(12, Math.ceil(mt.duration + 4), Math.ceil(mt.currentTime + 4)),
  );

  const timelineWidthPx = $derived(Math.round(timelineSeconds * pxPerSec));

  const rulerStep = $derived(computeRulerStep(pxPerSec, 76));

  const majorTicks = $derived.by(() => {
    const ticks: number[] = [];
    const step = rulerStep.major;
    for (let t = 0; t <= timelineSeconds + 0.001; t += step) {
      ticks.push(Math.round(t * 1000) / 1000);
    }
    return ticks;
  });

  const minorTicks = $derived.by(() => {
    const ticks: number[] = [];
    const step = rulerStep.minor;
    if (step * pxPerSec < 10) return ticks;
    for (let t = 0; t <= timelineSeconds + 0.001; t += step) {
      ticks.push(Math.round(t * 1000) / 1000);
    }
    return ticks;
  });

  const markerPins = $derived(
    mt.markers.map((marker) => ({
      time: marker.time,
      section: marker.position.section,
      label:
        sections.find((s) => s.index === marker.position.section)?.label ??
        `#${marker.position.section + 1}`,
    })),
  );

  const loopLabel = $derived(
    mt.loop?.enabled
      ? m.clearLoop()
      : loopDraftStart !== null
        ? m.setLoopEnd()
        : m.setLoopStart(),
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

  function formatOffsetMs(offsetSec: number): string {
    const ms = Math.round(offsetSec * 1000);
    if (ms === 0) return "0 ms";
    return ms > 0 ? `+${ms} ms` : `${ms} ms`;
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

  function zoomIn() {
    pxPerSec = Math.min(MAX_PX_PER_SEC, Math.round(pxPerSec * 1.4));
  }

  function zoomOut() {
    pxPerSec = Math.max(MIN_PX_PER_SEC, Math.round(pxPerSec / 1.4));
  }

  function zoomFit() {
    const available = scrollContainer
      ? Math.max(240, scrollContainer.clientWidth - 260)
      : 720;
    const span = Math.max(4, mt.duration + 1);
    pxPerSec = Math.max(
      MIN_PX_PER_SEC,
      Math.min(MAX_PX_PER_SEC, Math.round(available / span)),
    );
  }

  function seekFromPointerEvent(event: PointerEvent, ruler: HTMLElement) {
    const rect = ruler.getBoundingClientRect();
    const x = Math.max(0, event.clientX - rect.left);
    const time = Math.max(
      0,
      Math.min(mt.duration || timelineSeconds, x / pxPerSec),
    );
    onSeek(time);
  }

  function handleRulerPointerDown(event: PointerEvent) {
    if (mt.recording) return;
    const target = event.currentTarget as HTMLElement;
    scrubbingRuler = true;
    target.setPointerCapture(event.pointerId);
    seekFromPointerEvent(event, target);
  }

  function handleRulerPointerMove(event: PointerEvent) {
    if (!scrubbingRuler) return;
    seekFromPointerEvent(event, event.currentTarget as HTMLElement);
  }

  function handleRulerPointerUp(event: PointerEvent) {
    if (!scrubbingRuler) return;
    scrubbingRuler = false;
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  }

  function handleClipPointerDown(event: PointerEvent, track: TrackState) {
    if (event.button !== 0) return;
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement;
    draggingTrackId = track.id;
    dragStartX = event.clientX;
    dragStartOffset = track.offset;
    dragLiveOffset = track.offset;
    target.setPointerCapture(event.pointerId);
  }

  function handleClipPointerMove(event: PointerEvent, track: TrackState) {
    if (draggingTrackId !== track.id) return;
    const deltaPx = event.clientX - dragStartX;
    const nextOffset = clampOffset(dragStartOffset + deltaPx / pxPerSec);
    dragLiveOffset = nextOffset;
    onUpdateTrack(track.id, { offset: nextOffset });
  }

  function handleClipPointerUp(event: PointerEvent, track: TrackState) {
    if (draggingTrackId !== track.id) return;
    draggingTrackId = null;
    dragLiveOffset = null;
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  }

  function handleClipKeydown(event: KeyboardEvent, track: TrackState) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.shiftKey ? 0.1 : 0.01;
    const delta = event.key === "ArrowLeft" ? -step : step;
    onUpdateTrack(track.id, { offset: clampOffset(track.offset + delta) });
  }

  function waveformPath(peaks: readonly number[]): string {
    if (peaks.length === 0) {
      return "M 0 50 L 1000 50";
    }
    const width = 1000;
    const mid = 50;
    const maxAmp = 44;
    const step = width / peaks.length;
    const parts: string[] = [];
    for (let i = 0; i < peaks.length; i += 1) {
      const amp = Math.max(1.5, (peaks[i] ?? 0) * maxAmp);
      const x = (i * step + step * 0.5).toFixed(1);
      const yTop = (mid - amp).toFixed(1);
      const yBot = (mid + amp).toFixed(1);
      parts.push(`M ${x} ${yTop} L ${x} ${yBot}`);
    }
    return parts.join(" ");
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  onDestroy(() => {
    draggingTrackId = null;
    scrubbingRuler = false;
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if open}
  <div
    id="rehearsal-drawer"
    role="dialog"
    aria-modal="true"
    aria-label={m.mixer()}
    class="fixed inset-0 z-40 flex flex-col bg-neutral-100 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
    data-rehearsal-studio
  >
    <!-- Top DAW transport & toolbar -->
    <header
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 bg-white px-2.5 py-2 dark:border-neutral-800 dark:bg-neutral-900 sm:px-4"
    >
      <div class="flex min-w-0 items-center gap-1.5">
        <IconButton
          icon={ArrowLeft}
          label={`${m.close()} ${m.mixer()}`}
          title={m.backToSong()}
          class="h-9 min-h-9 w-9 min-w-9 shrink-0"
          onclick={onClose}
        />
        <div class="min-w-0">
          <h2
            class="truncate text-sm font-semibold text-neutral-900 dark:text-white"
          >
            {songTitle || m.mixer()}
          </h2>
          {#if songTitle}
            <p
              class="hidden truncate text-[11px] text-neutral-500 dark:text-neutral-400 sm:block"
            >
              {m.mixer()}
            </p>
          {/if}
        </div>
      </div>

      <!-- Transport controls -->
      <div
        class="flex items-center gap-1 rounded-xl border border-neutral-200 bg-neutral-50 px-1.5 py-1 dark:border-neutral-800 dark:bg-neutral-950"
      >
        <IconButton
          icon={SkipBack}
          label={m.returnToStart()}
          disabled={mt.tracks.length === 0 || mt.recording}
          class="!h-8 !min-h-8 !w-8 !min-w-8"
          onclick={onReturnToStart}
        />
        <IconButton
          icon={mt.playing ? Pause : Play}
          label={mt.playing ? m.pause() : m.play()}
          disabled={mt.tracks.length === 0 || mt.recording || mt.countingIn}
          class="!h-8 !min-h-8 !w-8 !min-w-8 !bg-brand-600 !text-white hover:!bg-brand-700 disabled:!bg-neutral-200 disabled:!text-neutral-400 dark:disabled:!bg-neutral-800"
          onclick={onPlayPause}
        />
        {#if mt.recording || mt.countingIn}
          <IconButton
            icon={Square}
            label={m.stopRecording()}
            class="!h-8 !min-h-8 !w-8 !min-w-8 !bg-rose-600 !text-white hover:!bg-rose-700"
            onclick={onRecordStop}
          />
        {:else}
          <IconButton
            icon={Mic}
            label={m.record()}
            disabled={!canRecord}
            title={canRecord ? m.record() : m.microphoneNeedsHttps()}
            class="!h-8 !min-h-8 !w-8 !min-w-8 !text-rose-600 hover:!bg-rose-50 dark:!text-rose-400 dark:hover:!bg-rose-950/60"
            onclick={onRecordStart}
          />
        {/if}

        <div
          class="mx-1 rounded-md bg-neutral-900 px-2 py-1 font-mono text-xs font-medium text-neutral-100 tabular-nums dark:bg-neutral-800"
          data-daw-timecode
        >
          {formatTimePrecise(mt.currentTime)}
          <span class="text-neutral-400">
            / {formatTimePrecise(mt.duration)}
          </span>
        </div>

        <button
          type="button"
          disabled={mt.tracks.length === 0 || mt.recording}
          aria-label={loopLabel}
          title={loopLabel}
          aria-pressed={Boolean(mt.loop?.enabled || loopDraftStart !== null)}
          onclick={onLoopClick}
          class={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors disabled:opacity-40 ${
            mt.loop?.enabled
              ? "bg-brand-100 text-brand-800 dark:bg-brand-900/70 dark:text-brand-200"
              : loopDraftStart !== null
                ? "bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200"
                : "text-neutral-600 hover:bg-neutral-200/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
          }`}
        >
          <Repeat size={14} aria-hidden="true" />
          <span class="hidden sm:inline">A–B</span>
        </button>
      </div>

      <!-- Spatial mode (Stereo / HRTF 3D) -->
      <div
        class="inline-flex items-center rounded-lg border border-neutral-200 bg-neutral-50 p-0.5 text-xs dark:border-neutral-800 dark:bg-neutral-950"
        role="group"
        aria-label={m.spatialAudio()}
      >
        <button
          type="button"
          aria-pressed={mt.spatialMode === "stereo"}
          onclick={() => onSpatialModeChange("stereo")}
          class={`rounded-md px-2 py-1 font-medium transition-colors ${
            mt.spatialMode === "stereo"
              ? "bg-white text-neutral-900 shadow-xs dark:bg-neutral-800 dark:text-white"
              : "text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
          }`}
        >
          {m.spatialStereo()}
        </button>
        <button
          type="button"
          aria-pressed={mt.spatialMode === "hrtf"}
          onclick={() => onSpatialModeChange("hrtf")}
          class={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
            mt.spatialMode === "hrtf"
              ? "bg-brand-600 text-white shadow-xs"
              : "text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
          }`}
        >
          <Headphones size={12} aria-hidden="true" />
          {m.spatialHrtf()}
        </button>
      </div>

      <!-- Zoom & studio actions -->
      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        <div
          class="hidden items-center gap-0.5 rounded-lg border border-neutral-200 bg-neutral-50 p-0.5 dark:border-neutral-800 dark:bg-neutral-950 sm:inline-flex"
        >
          <IconButton
            icon={ZoomOut}
            label={m.zoomOut()}
            class="!h-7 !min-h-7 !w-7 !min-w-7"
            onclick={zoomOut}
          />
          <button
            type="button"
            onclick={zoomFit}
            class="rounded-md px-2 py-1 text-[11px] font-semibold text-neutral-600 hover:bg-neutral-200/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            {m.zoomFit()}
          </button>
          <IconButton
            icon={ZoomIn}
            label={m.zoomIn()}
            class="!h-7 !min-h-7 !w-7 !min-w-7"
            onclick={zoomIn}
          />
        </div>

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

        <IconButton
          icon={Settings2}
          label={m.recordingOptions()}
          pressed={recordingPanelOpen}
          class={`!h-8 !min-h-8 !w-8 !min-w-8 ${
            recordingPanelOpen
              ? "!bg-brand-100 !text-brand-800 dark:!bg-brand-900/70 dark:!text-brand-200"
              : ""
          }`}
          onclick={() => {
            recordingPanelOpen = !recordingPanelOpen;
            if (recordingPanelOpen) markersPanelOpen = false;
          }}
        />
        {#if sections.length > 0}
          <IconButton
            icon={Bookmark}
            label={`${m.markers()} (${mt.markers.length}/${sections.length})`}
            pressed={markersPanelOpen}
            class={`!h-8 !min-h-8 !w-8 !min-w-8 ${
              markersPanelOpen
                ? "!bg-brand-100 !text-brand-800 dark:!bg-brand-900/70 dark:!text-brand-200"
                : ""
            }`}
            onclick={() => {
              markersPanelOpen = !markersPanelOpen;
              if (markersPanelOpen) recordingPanelOpen = false;
            }}
          />
        {/if}
      </div>
    </header>

    <!-- Live recording meter strip -->
    {#if mt.recording || mt.countingIn}
      <div
        class="flex shrink-0 items-center gap-3 border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
        role="status"
      >
        <span class="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-600"></span>
        {#if mt.countingIn}
          <span class="font-semibold">{m.countingIn()}: {mt.countInBeat}</span>
        {:else}
          <span class="font-semibold">{m.record()}</span>
        {/if}
        <div
          class="h-2 w-32 overflow-hidden rounded-full bg-rose-200 dark:bg-rose-900/60"
          aria-label={m.inputLevel()}
        >
          <div
            class="h-full bg-rose-600 transition-[width] duration-75"
            style={`width: ${Math.round(Math.min(1, mt.inputLevel) * 100)}%`}
          ></div>
        </div>
      </div>
    {/if}

    <!-- Alerts -->
    {#if !canRecord}
      <p
        class="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
      >
        {m.microphoneNeedsHttps()}
      </p>
    {/if}

    {#if error}
      <p
        class="shrink-0 border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
        role="alert"
      >
        {error}
      </p>
    {/if}

    <!-- Collapsible Recording Options bar -->
    {#if recordingPanelOpen}
      <section
        class="flex shrink-0 flex-wrap items-end gap-4 border-b border-neutral-200 bg-white px-4 py-3 text-xs dark:border-neutral-800 dark:bg-neutral-900"
      >
        <label class="grid gap-1">
          <span class="font-medium text-neutral-600 dark:text-neutral-300">
            {m.microphone()}
          </span>
          <select
            value={selectedDeviceId}
            onchange={(event) =>
              onDeviceChange((event.currentTarget as HTMLSelectElement).value)}
            class="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
          >
            <option value="">{m.defaultMicrophone()}</option>
            {#each audioInputs as input (input.deviceId)}
              <option value={input.deviceId}>{input.label}</option>
            {/each}
          </select>
        </label>

        <label class="grid gap-1">
          <span class="font-medium text-neutral-600 dark:text-neutral-300">
            {m.countIn()}
          </span>
          <select
            value={String(countInBeats)}
            onchange={(event) =>
              onCountInChange(
                Number((event.currentTarget as HTMLSelectElement).value),
              )}
            class="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
          >
            <option value="0">{m.countInOff()}</option>
            <option value="3">{m.countInBeats({ beats: 3 })}</option>
            <option value="4">{m.countInBeats({ beats: 4 })}</option>
          </select>
        </label>

        <label class="grid gap-1">
          <span class="font-medium text-neutral-600 dark:text-neutral-300">
            {m.latencyCompensation()}
          </span>
          <input
            type="number"
            min="-500"
            max="500"
            step="5"
            placeholder="Auto"
            value={latencyMs ?? ""}
            onchange={handleLatencyInput}
            class="w-28 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs tabular-nums text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
          />
        </label>

        <p class="text-[11px] text-neutral-500 dark:text-neutral-400">
          {m.headphonesTip()}
        </p>
      </section>
    {/if}

    <!-- Collapsible Section Markers bar -->
    {#if markersPanelOpen && sections.length > 0}
      <section
        class="grid shrink-0 gap-2 border-b border-neutral-200 bg-white px-4 py-3 text-xs dark:border-neutral-800 dark:bg-neutral-900"
      >
        <div class="flex flex-wrap items-center gap-2">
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
          <span class="text-[11px] text-neutral-500 dark:text-neutral-400">
            {m.markModeHint()}
          </span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          {#each sectionRows as section (section.index)}
            <div
              class="inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1 dark:border-neutral-800 dark:bg-neutral-950"
            >
              <button
                type="button"
                disabled={section.time === undefined}
                onclick={() =>
                  section.time !== undefined && onJumpToMarker(section.time)}
                class="font-medium text-neutral-800 disabled:opacity-60 dark:text-neutral-200"
              >
                {section.label}
                <span class="ml-1 font-mono text-[11px] text-neutral-500">
                  {section.time !== undefined ? formatTime(section.time) : "—"}
                </span>
              </button>
              <IconButton
                icon={Bookmark}
                label={m.setMarkerNow()}
                class="!h-6 !min-h-6 !w-6 !min-w-6"
                onclick={() => onSetSectionMarkerNow(section.index)}
              />
              {#if section.time !== undefined}
                <IconButton
                  icon={X}
                  label={m.clearMarker()}
                  class="!h-6 !min-h-6 !w-6 !min-w-6"
                  onclick={() => onClearSectionMarker(section.index)}
                />
              {/if}
            </div>
          {/each}
        </div>
      </section>
    {/if}

    <!-- Pending recorded take banner -->
    {#if pendingTake}
      <section
        class="flex shrink-0 flex-wrap items-center gap-2 border-b border-brand-200 bg-brand-50 px-4 py-2 dark:border-brand-800 dark:bg-brand-950/40"
        data-pending-take-card
      >
        <span class="text-xs font-semibold text-brand-900 dark:text-brand-100">
          {m.recordedTake()} ({formatTime(pendingTake.duration)})
        </span>
        <input
          type="text"
          value={pendingTakeName}
          aria-label={m.trackName()}
          class="w-44 rounded-lg border border-neutral-300 bg-white px-2 py-1 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          oninput={(event) =>
            onPendingTakeNameChange(
              (event.currentTarget as HTMLInputElement).value,
            )}
        />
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
        <Button size="sm" variant="ghost" icon={X} onclick={onDiscardTake}>
          {m.discardTake()}
        </Button>
      </section>
    {/if}

    <!-- Main DAW arrangement workspace -->
    {#if mt.tracks.length === 0}
      <div
        class="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
      >
        <p class="max-w-sm text-sm text-neutral-600 dark:text-neutral-400">
          {m.noTracksYet()}
        </p>
        <div class="flex flex-wrap items-center justify-center gap-2">
          <Button
            variant="danger"
            icon={Mic}
            disabled={!canRecord || mt.recording || mt.countingIn}
            onclick={onRecordStart}
          >
            {m.record()}
          </Button>
          <Button
            variant="secondary"
            icon={Upload}
            disabled={mt.recording || mt.countingIn}
            onclick={() => fileInput?.click()}
          >
            {m.importAudio()}
          </Button>
        </div>
      </div>
    {:else}
      <div
        bind:this={scrollContainer}
        class="relative flex-1 overflow-auto bg-neutral-100 dark:bg-neutral-950"
      >
        <div class="w-max min-w-full">
          <!-- Sticky header row: corner + time ruler -->
          <div
            class="sticky top-0 z-30 flex h-10 border-b border-neutral-300 bg-neutral-200/95 backdrop-blur-xs dark:border-neutral-800 dark:bg-neutral-900/95"
          >
            <div
              class="sticky left-0 z-40 flex w-44 shrink-0 items-center justify-between border-r border-neutral-300 bg-neutral-200 px-3 text-[11px] font-semibold uppercase tracking-wide text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400 sm:w-60"
            >
              <span>{m.tracks()} ({mt.tracks.length})</span>
              <span class="font-mono text-[10px] font-normal">
                {mt.spatialMode === "hrtf"
                  ? m.spatialHrtf()
                  : m.spatialStereo()}
              </span>
            </div>

            <!-- Interactive Time Ruler -->
            <div
              class="relative h-full shrink-0 cursor-pointer select-none"
              style={`width: ${timelineWidthPx}px`}
              role="slider"
              tabindex="0"
              aria-label={m.seekTimeline()}
              aria-valuemin={0}
              aria-valuemax={Math.round(mt.duration * 100) / 100}
              aria-valuenow={Math.round(mt.currentTime * 100) / 100}
              onpointerdown={handleRulerPointerDown}
              onpointermove={handleRulerPointerMove}
              onpointerup={handleRulerPointerUp}
              onkeydown={(event) => {
                if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  onSeek(Math.max(0, mt.currentTime - 1));
                } else if (event.key === "ArrowRight") {
                  event.preventDefault();
                  onSeek(Math.min(mt.duration, mt.currentTime + 1));
                }
              }}
              data-daw-ruler
            >
              {#if mt.loop?.enabled}
                <div
                  class="pointer-events-none absolute top-0 bottom-0 border-x border-brand-500 bg-brand-500/20"
                  style={`left: ${mt.loop.start * pxPerSec}px; width: ${Math.max(2, (mt.loop.end - mt.loop.start) * pxPerSec)}px`}
                ></div>
              {/if}

              {#each minorTicks as tick (tick)}
                <div
                  class="pointer-events-none absolute bottom-0 h-1.5 w-px bg-neutral-400/60 dark:bg-neutral-600/70"
                  style={`left: ${tick * pxPerSec}px`}
                ></div>
              {/each}

              {#each majorTicks as tick (tick)}
                <div
                  class="pointer-events-none absolute top-0 bottom-0 border-l border-neutral-400/80 dark:border-neutral-700"
                  style={`left: ${tick * pxPerSec}px`}
                >
                  <span
                    class="ml-1 font-mono text-[10px] text-neutral-600 tabular-nums dark:text-neutral-400"
                  >
                    {formatTime(tick)}
                  </span>
                </div>
              {/each}

              {#each markerPins as pin (pin.section)}
                <button
                  type="button"
                  onclick={(event) => {
                    event.stopPropagation();
                    onJumpToMarker(pin.time);
                  }}
                  title={`${pin.label} (${formatTime(pin.time)})`}
                  class="absolute bottom-0.5 z-10 -translate-x-1 rounded-xs bg-brand-600 px-1 py-0.5 text-[10px] font-semibold leading-none text-white shadow-xs hover:bg-brand-700"
                  style={`left: ${pin.time * pxPerSec}px`}
                >
                  {pin.label}
                </button>
              {/each}

              <!-- Playhead head triangle -->
              <div
                class="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 bg-rose-600"
                style={`left: ${mt.currentTime * pxPerSec}px`}
              >
                <div
                  class="absolute -top-0.5 -left-1.5 h-3 w-3 rounded-b-sm bg-rose-600"
                ></div>
              </div>
            </div>
          </div>

          <!-- Track rows -->
          {#each trackRows as { track, palette, audible, clipLeftPx, clipWidthPx } (track.id)}
            <div
              class="flex border-b border-neutral-200 dark:border-neutral-800/90"
              data-track-row
            >
              <!-- Sticky Track Header -->
              <div
                class="sticky left-0 z-20 flex w-44 shrink-0 overflow-hidden border-r border-neutral-300 bg-white dark:border-neutral-800 dark:bg-neutral-900 sm:w-60"
              >
                <div class={`w-1.5 shrink-0 ${palette.accent}`}></div>
                <div
                  class="flex min-w-0 flex-1 flex-col justify-center gap-1.5 px-2 py-2"
                >
                  <div class="flex items-center gap-1">
                    <input
                      type="text"
                      value={track.name}
                      aria-label={m.trackName()}
                      class="min-w-0 flex-1 rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-neutral-900 hover:border-neutral-300 focus:border-brand-500 focus:bg-white dark:text-neutral-100 dark:hover:border-neutral-700 dark:focus:bg-neutral-950 sm:text-sm"
                      onchange={(event) =>
                        onUpdateTrack(track.id, {
                          name: (event.currentTarget as HTMLInputElement).value,
                        })}
                    />
                    <button
                      type="button"
                      aria-label={`${m.mute()} ${track.name}`}
                      aria-pressed={track.mute}
                      onclick={() =>
                        onUpdateTrack(track.id, { mute: !track.mute })}
                      class={`flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-[11px] font-bold transition-colors ${
                        track.mute
                          ? "bg-amber-500 text-white"
                          : "border border-neutral-300 bg-neutral-50 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
                      }`}
                    >
                      M
                    </button>
                    <button
                      type="button"
                      aria-label={`${m.solo()} ${track.name}`}
                      aria-pressed={track.solo}
                      onclick={() =>
                        onUpdateTrack(track.id, { solo: !track.solo })}
                      class={`flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-[11px] font-bold transition-colors ${
                        track.solo
                          ? "bg-brand-600 text-white"
                          : "border border-neutral-300 bg-neutral-50 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
                      }`}
                    >
                      S
                    </button>
                    <IconButton
                      icon={expandedTracks[track.id] ? ChevronUp : ChevronDown}
                      label={m.trackDetails()}
                      class="!h-6 !min-h-6 !w-6 !min-w-6 shrink-0"
                      onclick={() => toggleTrackExpanded(track.id)}
                    />
                  </div>

                  <div class="flex items-center gap-1.5">
                    <input
                      type="range"
                      min="0"
                      max="1.5"
                      step="0.02"
                      value={track.gain}
                      aria-label={`${m.volume()} ${track.name}`}
                      class="h-1.5 min-w-0 flex-1 accent-brand-600"
                      oninput={(event) =>
                        onUpdateTrack(track.id, {
                          gain: Number(
                            (event.currentTarget as HTMLInputElement).value,
                          ),
                        })}
                    />
                    <span
                      class="w-8 shrink-0 text-right font-mono text-[10px] text-neutral-500 tabular-nums dark:text-neutral-400"
                    >
                      {Math.round(track.gain * 100)}%
                    </span>
                  </div>

                  <div
                    class="flex items-center justify-between text-[10px] text-neutral-500 dark:text-neutral-400"
                  >
                    <span class="font-mono tabular-nums">
                      {m.pan()}: {formatPan(track.pan)}
                    </span>
                    <span class="font-mono tabular-nums" data-track-offset>
                      {formatOffsetMs(track.offset)}
                    </span>
                  </div>

                  {#if expandedTracks[track.id]}
                    <div
                      class="mt-1 grid min-w-0 gap-2 border-t border-neutral-200 pt-2 text-xs dark:border-neutral-800"
                    >
                      <label class="flex min-w-0 items-center gap-1">
                        <span class="shrink-0 text-[10px] text-neutral-500">
                          {m.pan()}
                        </span>
                        <input
                          type="range"
                          min="-1"
                          max="1"
                          step="0.05"
                          value={track.pan}
                          aria-label={`${m.pan()} ${track.name}`}
                          class="h-1.5 min-w-0 flex-1 accent-brand-600"
                          oninput={(event) =>
                            onUpdateTrack(track.id, {
                              pan: Number(
                                (event.currentTarget as HTMLInputElement).value,
                              ),
                            })}
                        />
                        <span
                          class="w-6 shrink-0 text-right font-mono text-[10px] tabular-nums"
                        >
                          {formatPan(track.pan)}
                        </span>
                      </label>

                      <div class="flex min-w-0 items-center gap-0.5">
                        <IconButton
                          icon={ChevronLeft}
                          label={m.nudgeEarlier()}
                          class="!h-6 !min-h-6 !w-6 !min-w-6 shrink-0"
                          onclick={() =>
                            onUpdateTrack(track.id, {
                              offset: clampOffset(track.offset - 0.01),
                            })}
                        />
                        <input
                          type="number"
                          step="5"
                          value={Math.round(track.offset * 1000)}
                          aria-label={`${m.offsetMs()} ${track.name}`}
                          class="w-12 min-w-0 flex-1 rounded-sm border border-neutral-300 bg-white px-1 py-0.5 text-center font-mono text-[11px] tabular-nums dark:border-neutral-700 dark:bg-neutral-950"
                          onchange={(event) => {
                            const ms = Number(
                              (event.currentTarget as HTMLInputElement).value,
                            );
                            if (Number.isFinite(ms)) {
                              onUpdateTrack(track.id, {
                                offset: clampOffset(ms / 1000),
                              });
                            }
                          }}
                        />
                        <IconButton
                          icon={ChevronRight}
                          label={m.nudgeLater()}
                          class="!h-6 !min-h-6 !w-6 !min-w-6 shrink-0"
                          onclick={() =>
                            onUpdateTrack(track.id, {
                              offset: clampOffset(track.offset + 0.01),
                            })}
                        />
                        <IconButton
                          icon={RotateCcw}
                          label={m.resetOffset()}
                          disabled={track.offset === 0}
                          class="!h-6 !min-h-6 !w-6 !min-w-6 shrink-0"
                          onclick={() => onUpdateTrack(track.id, { offset: 0 })}
                        />
                      </div>

                      <div
                        class="flex min-w-0 items-center justify-between pt-0.5"
                      >
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={Download}
                          onclick={() => onDownloadTrack(track.id)}
                        >
                          {m.exportTrack()}
                        </Button>
                        <IconButton
                          icon={Trash2}
                          label={`${m.deleteTrack()} ${track.name}`}
                          class="!h-7 !min-h-7 !w-7 !min-w-7 shrink-0 !text-rose-600 dark:!text-rose-400"
                          onclick={() => onDeleteTrack(track.id)}
                        />
                      </div>
                    </div>
                  {/if}
                </div>
              </div>

              <!-- Track Waveform Lane -->
              <div
                class="relative min-h-[88px] shrink-0 overflow-hidden bg-neutral-50 dark:bg-neutral-950"
                style={`width: ${timelineWidthPx}px`}
              >
                <!-- Grid lines -->
                {#each majorTicks as tick (tick)}
                  <div
                    class="pointer-events-none absolute top-0 bottom-0 border-l border-neutral-200/80 dark:border-neutral-800/70"
                    style={`left: ${tick * pxPerSec}px`}
                  ></div>
                {/each}

                <!-- A-B loop highlight -->
                {#if mt.loop?.enabled}
                  <div
                    class="pointer-events-none absolute top-0 bottom-0 bg-brand-500/10"
                    style={`left: ${mt.loop.start * pxPerSec}px; width: ${Math.max(2, (mt.loop.end - mt.loop.start) * pxPerSec)}px`}
                  ></div>
                {/if}

                <!-- Draggable Audio Waveform Clip -->
                {#if track.loaded && track.duration > 0}
                  <div
                    role="slider"
                    tabindex="0"
                    aria-label={`${m.offsetMs()} ${track.name}`}
                    aria-valuemin={-60000}
                    aria-valuemax={600000}
                    aria-valuenow={Math.round(track.offset * 1000)}
                    data-track-clip={track.id}
                    onpointerdown={(event) =>
                      handleClipPointerDown(event, track)}
                    onpointermove={(event) =>
                      handleClipPointerMove(event, track)}
                    onpointerup={(event) => handleClipPointerUp(event, track)}
                    onkeydown={(event) => handleClipKeydown(event, track)}
                    style={`left: ${clipLeftPx}px; width: ${clipWidthPx}px; touch-action: pan-y;`}
                    class={`absolute top-2 bottom-2 flex cursor-grab flex-col overflow-hidden rounded-lg border select-none active:cursor-grabbing ${palette.clip} ${
                      audible ? "" : "opacity-40"
                    } ${
                      draggingTrackId === track.id
                        ? "ring-2 ring-brand-500 shadow-md"
                        : ""
                    }`}
                  >
                    <div
                      class={`flex items-center justify-between gap-2 px-1.5 py-0.5 text-[10px] font-semibold ${palette.header}`}
                    >
                      <span class="truncate">{track.name}</span>
                      <span class="shrink-0 font-mono tabular-nums opacity-80">
                        {draggingTrackId === track.id && dragLiveOffset !== null
                          ? formatOffsetMs(dragLiveOffset)
                          : formatTime(track.duration)}
                      </span>
                    </div>
                    <svg
                      viewBox="0 0 1000 100"
                      preserveAspectRatio="none"
                      class="h-full w-full flex-1"
                      aria-hidden="true"
                    >
                      <line
                        x1="0"
                        y1="50"
                        x2="1000"
                        y2="50"
                        stroke="currentColor"
                        stroke-opacity="0.18"
                        stroke-width="1"
                      />
                      <path
                        d={waveformPath(track.peaks)}
                        stroke="currentColor"
                        stroke-width="2.5"
                        stroke-linecap="round"
                        class={palette.wave}
                      />
                    </svg>
                  </div>
                {/if}

                <!-- Vertical Playhead -->
                <div
                  class="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-rose-600/90"
                  style={`left: ${mt.currentTime * pxPerSec}px`}
                ></div>
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <!-- Footer status bar -->
    <footer
      class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-neutral-200 bg-white px-4 py-1.5 text-[11px] text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400"
    >
      <span>{m.dragToAlignHint()}</span>
      <span>{m.localOnlyNotice()}</span>
    </footer>
  </div>
{/if}
