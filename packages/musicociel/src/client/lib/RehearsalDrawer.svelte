<script lang="ts">
  import { asset } from "$app/paths";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import { onDestroy } from "svelte";
  import {
    ArrowLeft,
    Bookmark,
    ChevronDown,
    ChevronFirst,
    ChevronLast,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Download,
    Headphones,
    ListRestart,
    Mic,
    Pause,
    Play,
    Repeat,
    RotateCcw,
    Save,
    Scissors,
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
    MIN_CLIP_DURATION,
    removeTrackClip,
    splitTrackClips,
    trimClipEnd,
    trimClipStart,
    type MultitrackState,
    type SpatialMode,
    type TrackClip,
    type TrackConfig,
    type TrackState,
    type WaveformEnvelope,
  } from "@musicociel/multitrack";
  import * as m from "./paraglide/messages.js";
  import Button from "@musicociel/ui/Button.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";
  import IconLink from "@musicociel/ui/IconLink.svelte";
  import LinkButton from "@musicociel/ui/LinkButton.svelte";
  import WaveformCanvas from "./WaveformCanvas.svelte";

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
    markMode: boolean;
    loopDraftStart: number | null;
    sections: SectionItem[];
    playlistQueue?: boolean;
    playlistLoop?: boolean;
    canStartPlayback?: boolean;
    onPreviousSong?: () => void;
    onNextSong?: () => void;
    onTogglePlaylistLoop?: () => void;
    canSaveToLibrary?: boolean;
    hasUnsavedChanges?: boolean;
    saving?: boolean;
    uploadPercent?: number | null;
    saveNotice?: string;
    sharedTrackIds?: Readonly<Record<string, boolean>>;
    getWaveformEnvelope: (
      trackId: string,
      trimStartSec: number,
      durationSec: number,
      columnCount: number,
    ) => WaveformEnvelope | null;
    closeHref: string;
    markModeHref: string;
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
    onDeviceChange: (deviceId: string) => void;
    onCountInChange: (beats: number) => void;
    onLatencyChange: (latencyMs: number | undefined) => void;
    onSetSectionMarkerNow: (section: number) => void;
    onClearSectionMarker: (section: number) => void;
    onJumpToMarker: (time: number) => void;
    onSaveToLibrary?: () => void;
    onDiscardChanges?: () => void;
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
    markMode,
    loopDraftStart,
    sections,
    playlistQueue = false,
    playlistLoop = false,
    canStartPlayback = false,
    onPreviousSong,
    onNextSong,
    onTogglePlaylistLoop,
    canSaveToLibrary = false,
    hasUnsavedChanges = false,
    saving = false,
    uploadPercent = null,
    saveNotice = "",
    sharedTrackIds,
    getWaveformEnvelope,
    closeHref,
    markModeHref,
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
    onDeviceChange,
    onCountInChange,
    onLatencyChange,
    onSetSectionMarkerNow,
    onClearSectionMarker,
    onJumpToMarker,
    onSaveToLibrary,
    onDiscardChanges,
  }: Props = $props();

  let dragActive = $state(false);

  interface StudioDragEvent extends Event {
    dataTransfer: { types: readonly string[]; files: FileList } | null;
    relatedTarget: unknown;
    currentTarget: HTMLElement;
  }

  function handleDragOver(event: StudioDragEvent) {
    if (mt.recording || mt.countingIn) return;
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    dragActive = true;
  }

  function handleDragLeave(event: StudioDragEvent) {
    const related = event.relatedTarget;
    if (
      related instanceof HTMLElement &&
      event.currentTarget.contains(related)
    ) {
      return;
    }
    dragActive = false;
  }

  function handleDrop(event: StudioDragEvent) {
    dragActive = false;
    if (mt.recording || mt.countingIn) return;
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    event.preventDefault();
    onImportFiles(files);
  }

  const TRACK_PALETTE = [
    {
      accent: "bg-brand-500",
      clip: "border-brand-500/75 bg-brand-500/12 dark:bg-brand-500/18",
      header: "bg-brand-500/20 text-brand-900 dark:text-brand-100",
      peakColor: "#9333ea",
      rmsColor: "#6b21a8",
    },
    {
      accent: "bg-sky-500",
      clip: "border-sky-500/75 bg-sky-500/12 dark:bg-sky-500/18",
      header: "bg-sky-500/20 text-sky-900 dark:text-sky-100",
      peakColor: "#0284c7",
      rmsColor: "#075985",
    },
    {
      accent: "bg-emerald-500",
      clip: "border-emerald-500/75 bg-emerald-500/12 dark:bg-emerald-500/18",
      header: "bg-emerald-500/20 text-emerald-900 dark:text-emerald-100",
      peakColor: "#059669",
      rmsColor: "#065f46",
    },
    {
      accent: "bg-amber-500",
      clip: "border-amber-500/75 bg-amber-500/12 dark:bg-amber-500/18",
      header: "bg-amber-500/20 text-amber-900 dark:text-amber-100",
      peakColor: "#d97706",
      rmsColor: "#92400e",
    },
    {
      accent: "bg-rose-500",
      clip: "border-rose-500/75 bg-rose-500/12 dark:bg-rose-500/18",
      header: "bg-rose-500/20 text-rose-900 dark:text-rose-100",
      peakColor: "#e11d48",
      rmsColor: "#9f1239",
    },
    {
      accent: "bg-indigo-500",
      clip: "border-indigo-500/75 bg-indigo-500/12 dark:bg-indigo-500/18",
      header: "bg-indigo-500/20 text-indigo-900 dark:text-indigo-100",
      peakColor: "#4f46e5",
      rmsColor: "#3730a3",
    },
  ] as const;

  const DEFAULT_MIN_PX_PER_SEC = 12;
  const ABSOLUTE_MIN_PX_PER_SEC = 0.05;
  const MAX_PX_PER_SEC = 480;

  type ClipDragMode = "move" | "trim-start" | "trim-end";

  let fileInput: HTMLInputElement | undefined = $state();
  let scrollContainer: HTMLDivElement | undefined = $state();
  let expandedTracks = $state<Record<string, boolean>>({});
  let recordingPanelOpen = $state(false);
  let markersPanelOpen = $state(false);
  let pxPerSec = $state(80);
  let selectedClip = $state<{ trackId: string; clipId: string } | null>(null);
  let activeDrag = $state<{
    trackId: string;
    clipId: string;
    mode: ClipDragMode;
    startX: number;
    origClip: TrackClip;
    liveLabel: string;
  } | null>(null);
  let scrubbingRuler = false;

  const sectionRows = $derived(
    sections.map((section) => ({
      ...section,
      time: markerTimeForSection(mt.markers, section.index),
    })),
  );

  const effectiveGains = $derived(effectiveTrackGains(mt.tracks));

  const trackRows = $derived(
    mt.tracks.map((track, index) => {
      const palette = TRACK_PALETTE[index % TRACK_PALETTE.length]!;
      return {
        track,
        palette,
        audible: (effectiveGains.get(track.id) ?? 0) > 0,
        generated: track.generated !== undefined,
        renderedClips: track.clips.map((clip) => {
          const leftPx = clip.start * pxPerSec;
          const widthPx = Math.max(16, clip.duration * pxPerSec);
          const cols = Math.max(16, Math.min(4096, Math.round(widthPx * 2)));
          return {
            clip,
            leftPx,
            widthPx,
            envelope: track.loaded
              ? getWaveformEnvelope(
                  track.id,
                  clip.trimStart,
                  clip.duration,
                  cols,
                )
              : null,
          };
        }),
      };
    }),
  );

  const timelineSeconds = $derived(
    Math.max(
      12,
      Math.ceil(mt.duration * 1.02 + 0.5),
      Math.ceil(mt.currentTime + 1),
    ),
  );

  const timelineWidthPx = $derived(
    Math.max(1, Math.floor(timelineSeconds * pxPerSec)),
  );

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

  function clipSpansTime(clip: TrackClip, time: number): boolean {
    return (
      time >= clip.start + MIN_CLIP_DURATION &&
      time <= clip.start + clip.duration - MIN_CLIP_DURATION
    );
  }

  const selectedTrackAndClip = $derived.by(() => {
    if (!selectedClip) return null;
    const track = mt.tracks.find((t) => t.id === selectedClip!.trackId);
    if (!track) return null;
    const clip = track.clips.find((c) => c.id === selectedClip!.clipId);
    if (!clip) return null;
    return { track, clip };
  });

  const onlyGeneratedTracks = $derived(
    mt.tracks.length > 0 &&
      mt.tracks.every((track) => track.generated !== undefined),
  );

  const canSplitAtPlayhead = $derived.by(() => {
    const t = mt.currentTime;
    if (
      selectedTrackAndClip &&
      selectedTrackAndClip.track.generated === undefined &&
      clipSpansTime(selectedTrackAndClip.clip, t)
    ) {
      return true;
    }
    return mt.tracks.some(
      (track) =>
        track.generated === undefined &&
        track.clips.some((clip) => clipSpansTime(clip, t)),
    );
  });

  function handleSplitAtPlayhead() {
    const t = mt.currentTime;
    if (
      selectedTrackAndClip &&
      selectedTrackAndClip.track.generated === undefined &&
      clipSpansTime(selectedTrackAndClip.clip, t)
    ) {
      const { track } = selectedTrackAndClip;
      const next = splitTrackClips(track.clips, t);
      onUpdateTrack(track.id, { clips: next });
      return;
    }
    for (const track of mt.tracks) {
      if (track.generated !== undefined) continue;
      if (!track.clips.some((clip) => clipSpansTime(clip, t))) continue;
      onUpdateTrack(track.id, { clips: splitTrackClips(track.clips, t) });
    }
  }

  function handleDeleteSelectedClip() {
    if (!selectedTrackAndClip) return;
    const { track, clip } = selectedTrackAndClip;
    if (track.generated !== undefined) return;
    const next = removeTrackClip(track.clips, clip.id);
    selectedClip = null;
    if (next.length === 0) {
      onDeleteTrack(track.id);
    } else {
      onUpdateTrack(track.id, { clips: next });
    }
  }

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

  function availableTimelineWidth(): number {
    if (!scrollContainer) return 720;
    const measuredHeader = scrollContainer.querySelector(
      "[data-track-row] > div:first-child",
    );
    const fallbackWidth = scrollContainer.clientWidth >= 640 ? 240 : 176;
    const headerWidth =
      measuredHeader instanceof HTMLElement
        ? measuredHeader.getBoundingClientRect().width
        : fallbackWidth;
    return Math.max(120, scrollContainer.clientWidth - headerWidth);
  }

  function fitPxPerSec(): number {
    const span = Math.max(1, timelineSeconds);
    return Math.max(
      ABSOLUTE_MIN_PX_PER_SEC,
      Math.min(MAX_PX_PER_SEC, availableTimelineWidth() / span),
    );
  }

  function minPxPerSec(): number {
    return Math.min(DEFAULT_MIN_PX_PER_SEC, fitPxPerSec());
  }

  function zoomIn() {
    pxPerSec = Math.min(MAX_PX_PER_SEC, pxPerSec * 1.4);
  }

  function zoomOut() {
    pxPerSec = Math.max(minPxPerSec(), pxPerSec / 1.4);
  }

  function zoomFit() {
    pxPerSec = fitPxPerSec();
    if (scrollContainer) {
      scrollContainer.scrollLeft = 0;
    }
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

  function startClipDrag(
    event: PointerEvent,
    track: TrackState,
    clip: TrackClip,
    mode: ClipDragMode,
  ) {
    if (event.button !== 0 || track.generated !== undefined) return;
    event.stopPropagation();
    selectedClip = { trackId: track.id, clipId: clip.id };
    const target = event.currentTarget as HTMLElement;
    activeDrag = {
      trackId: track.id,
      clipId: clip.id,
      mode,
      startX: event.clientX,
      origClip: { ...clip },
      liveLabel:
        mode === "move"
          ? formatOffsetMs(clip.start)
          : formatTimePrecise(clip.duration),
    };
    target.setPointerCapture(event.pointerId);
  }

  function moveClipDrag(
    event: PointerEvent,
    track: TrackState,
    clip: TrackClip,
  ) {
    if (
      !activeDrag ||
      activeDrag.trackId !== track.id ||
      activeDrag.clipId !== clip.id
    ) {
      return;
    }
    const deltaSec = (event.clientX - activeDrag.startX) / pxPerSec;
    const orig = activeDrag.origClip;
    let updated: TrackClip;
    if (activeDrag.mode === "move") {
      updated = { ...orig, start: clampOffset(orig.start + deltaSec) };
      activeDrag = { ...activeDrag, liveLabel: formatOffsetMs(updated.start) };
    } else if (activeDrag.mode === "trim-start") {
      updated = trimClipStart(orig, orig.start + deltaSec, track.duration);
      activeDrag = {
        ...activeDrag,
        liveLabel: formatTimePrecise(updated.duration),
      };
    } else {
      updated = trimClipEnd(orig, orig.duration + deltaSec, track.duration);
      activeDrag = {
        ...activeDrag,
        liveLabel: formatTimePrecise(updated.duration),
      };
    }
    const nextClips = track.clips.map((c) => (c.id === clip.id ? updated : c));
    onUpdateTrack(track.id, { clips: nextClips });
  }

  function endClipDrag(
    event: PointerEvent,
    track: TrackState,
    clip: TrackClip,
  ) {
    if (
      !activeDrag ||
      activeDrag.trackId !== track.id ||
      activeDrag.clipId !== clip.id
    ) {
      return;
    }
    activeDrag = null;
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  }

  function handleClipKeydown(
    event: KeyboardEvent,
    track: TrackState,
    clip: TrackClip,
  ) {
    if (track.generated !== undefined) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.shiftKey ? 0.1 : 0.01;
      const delta = event.key === "ArrowLeft" ? -step : step;
      const nextClips = track.clips.map((c) =>
        c.id === clip.id ? { ...c, start: clampOffset(c.start + delta) } : c,
      );
      onUpdateTrack(track.id, { clips: nextClips });
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      selectedClip = { trackId: track.id, clipId: clip.id };
      handleDeleteSelectedClip();
    }
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT")
    ) {
      return;
    }
    if (
      (event.key === "s" || event.key === "S") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      canSplitAtPlayhead
    ) {
      event.preventDefault();
      handleSplitAtPlayhead();
    }
  }

  onDestroy(() => {
    activeDrag = null;
    scrubbingRuler = false;
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if open}
  <div
    id="rehearsal-drawer"
    role="dialog"
    tabindex="-1"
    aria-modal="true"
    aria-label={m.mixer()}
    class="fixed inset-0 z-40 flex flex-col bg-neutral-100 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
    data-rehearsal-studio
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
  >
    {#if dragActive}
      <div
        class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-brand-600/15 backdrop-blur-[1px]"
      >
        <div
          class="rounded-2xl border-2 border-dashed border-brand-500 bg-white/95 px-6 py-4 text-sm font-semibold text-brand-700 shadow-lg dark:bg-neutral-900/95 dark:text-brand-300"
        >
          {m.dropAudioFilesHere()}
        </div>
      </div>
    {/if}
    <!-- Top DAW transport & toolbar -->
    <PageHeader class="!h-auto min-h-11 flex-wrap gap-2 px-2.5 py-2 sm:px-4">
      <div class="flex min-w-0 items-center gap-1.5">
        <IconLink
          icon={ArrowLeft}
          label={`${m.close()} ${m.mixer()}`}
          title={m.backToSong()}
          class="h-9 min-h-9 w-9 min-w-9 shrink-0"
          href={closeHref}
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
        {#if playlistQueue && onPreviousSong}
          <IconButton
            icon={ChevronFirst}
            label={m.previousSong()}
            class="!h-8 !min-h-8 !w-8 !min-w-8"
            onclick={onPreviousSong}
          />
        {/if}
        <IconButton
          icon={mt.playing ? Pause : Play}
          label={mt.playing ? m.pause() : m.play()}
          disabled={((mt.tracks.length === 0 || mt.duration <= 0) &&
            !canStartPlayback) ||
            mt.recording ||
            mt.countingIn}
          class="!h-8 !min-h-8 !w-8 !min-w-8 !bg-brand-600 !text-white hover:!bg-brand-700 disabled:!bg-neutral-200 disabled:!text-neutral-400 dark:disabled:!bg-neutral-800"
          onclick={onPlayPause}
        />
        {#if playlistQueue && onNextSong}
          <IconButton
            icon={ChevronLast}
            label={m.nextSong()}
            class="!h-8 !min-h-8 !w-8 !min-w-8"
            onclick={onNextSong}
          />
        {/if}
        {#if playlistQueue && onTogglePlaylistLoop}
          <IconButton
            icon={ListRestart}
            label={m.repeatPlaylist()}
            pressed={playlistLoop}
            class={`!h-8 !min-h-8 !w-8 !min-w-8 ${
              playlistLoop
                ? "!bg-brand-50 !text-brand-700 dark:!bg-brand-950 dark:!text-brand-200"
                : ""
            }`}
            onclick={onTogglePlaylistLoop}
          />
        {/if}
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

      <!-- Clip edit controls (Split at playhead / Delete selected clip) -->
      <div
        class="inline-flex items-center gap-0.5 rounded-lg border border-neutral-200 bg-neutral-50 p-0.5 dark:border-neutral-800 dark:bg-neutral-950"
      >
        <IconButton
          icon={Scissors}
          label={m.splitAtPlayhead()}
          title={`${m.splitAtPlayhead()} (S)`}
          disabled={!canSplitAtPlayhead || mt.recording}
          class="!h-7 !min-h-7 !w-7 !min-w-7"
          onclick={handleSplitAtPlayhead}
        />
        {#if selectedTrackAndClip}
          <IconButton
            icon={Trash2}
            label={m.deleteClip()}
            title={m.deleteClip()}
            disabled={mt.recording}
            class="!h-7 !min-h-7 !w-7 !min-w-7 !text-rose-600 dark:!text-rose-400"
            onclick={handleDeleteSelectedClip}
          />
        {/if}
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
          class="inline-flex items-center gap-0.5 rounded-lg border border-neutral-200 bg-neutral-50 p-0.5 dark:border-neutral-800 dark:bg-neutral-950"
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
          disabled={mt.recording || mt.countingIn || saving}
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

        {#if canSaveToLibrary && onSaveToLibrary}
          {#if hasUnsavedChanges && !saving && onDiscardChanges}
            <Button
              size="sm"
              variant="ghost"
              disabled={mt.recording || mt.countingIn}
              onclick={onDiscardChanges}
            >
              {m.discardTrackChanges()}
            </Button>
          {/if}
          <span class="inline-flex" data-save-arrangement>
            <Button
              size="sm"
              variant={hasUnsavedChanges ? "primary" : "secondary"}
              icon={Save}
              disabled={!hasUnsavedChanges ||
                saving ||
                mt.recording ||
                mt.countingIn}
              onclick={onSaveToLibrary}
            >
              {#if saving}
                {uploadPercent !== null
                  ? m.uploadingAudioProgress({ percent: uploadPercent })
                  : m.savingToLibrary()}
              {:else if saveNotice && !hasUnsavedChanges}
                {saveNotice}
              {:else}
                {m.saveToLibrary()}
              {/if}
            </Button>
          </span>
        {/if}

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
    </PageHeader>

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
            placeholder={m.autoPlaceholder()}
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
          <LinkButton
            size="sm"
            variant={markMode ? "primary" : "secondary"}
            icon={Bookmark}
            href={markModeHref}
          >
            {m.markMode()}
          </LinkButton>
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
              class="sticky left-0 z-40 flex w-44 shrink-0 items-center justify-between border-r border-neutral-300 bg-neutral-200 px-3 text-[11px] font-semibold uppercase tracking-wide text-neutral-600 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400 sm:w-60 lg:w-72"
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
          {#each trackRows as { track, palette, audible, generated, renderedClips } (track.id)}
            <div
              class="flex border-b border-neutral-200 dark:border-neutral-800/90"
              data-track-row
            >
              <!-- Sticky Track Header -->
              <div
                class="sticky left-0 z-20 flex w-44 shrink-0 overflow-hidden border-r border-neutral-300 bg-white dark:border-neutral-800 dark:bg-neutral-900 sm:w-60 lg:w-72"
              >
                <div class={`w-1.5 shrink-0 ${palette.accent}`}></div>
                <div
                  class="flex min-w-0 flex-1 flex-col justify-center gap-1.5 px-2 py-2"
                >
                  <div class="flex items-center gap-1">
                    <input
                      type="text"
                      value={track.name}
                      title={track.name}
                      aria-label={m.trackName()}
                      class="min-w-0 flex-1 rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-neutral-900 hover:border-neutral-300 focus:border-brand-500 focus:bg-white dark:text-neutral-100 dark:hover:border-neutral-700 dark:focus:bg-neutral-950 sm:text-sm"
                      onchange={(event) =>
                        onUpdateTrack(track.id, {
                          name: (event.currentTarget as HTMLInputElement).value,
                        })}
                    />
                    {#if canSaveToLibrary && sharedTrackIds && !generated && !sharedTrackIds[track.id]}
                      <span
                        class="shrink-0 rounded-sm bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200"
                        data-track-draft-badge
                      >
                        {m.trackLocalDraft()}
                      </span>
                    {/if}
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
                      {m.muteShort()}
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
                      {m.soloShort()}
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
                          disabled={generated}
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
                          disabled={generated}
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
                          disabled={generated}
                          class="!h-6 !min-h-6 !w-6 !min-w-6 shrink-0"
                          onclick={() =>
                            onUpdateTrack(track.id, {
                              offset: clampOffset(track.offset + 0.01),
                            })}
                        />
                        <IconButton
                          icon={RotateCcw}
                          label={m.resetOffset()}
                          disabled={generated || track.offset === 0}
                          class="!h-6 !min-h-6 !w-6 !min-w-6 shrink-0"
                          onclick={() => onUpdateTrack(track.id, { offset: 0 })}
                        />
                      </div>

                      {#if generated}
                        <p
                          class="pt-0.5 text-[10px] leading-snug text-neutral-500 dark:text-neutral-400"
                        >
                          {m.generatedScoreSoundAttribution()}
                          {m.licenses()}:
                          <a
                            class="text-brand-600 underline dark:text-brand-400"
                            href={asset("licenses/generaluser.txt")}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {m.generalUserGs()}
                          </a>
                          ·
                          <a
                            class="text-brand-600 underline dark:text-brand-400"
                            href={asset("licenses/spessasynth_core.txt")}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {m.spessasynthCore()}
                          </a>
                        </p>
                      {:else}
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
                      {/if}
                    </div>
                  {/if}
                </div>
              </div>

              <!-- Track Waveform Lane -->
              <div
                class="relative min-h-[92px] shrink-0 overflow-hidden bg-neutral-50 dark:bg-neutral-950"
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

                <!-- Draggable & Resizable Audio Waveform Clips -->
                {#each renderedClips as { clip, leftPx, widthPx, envelope } (clip.id)}
                  <!-- Generated clips are intentionally non-interactive. -->
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                  <div
                    role={generated ? undefined : "slider"}
                    tabindex={generated ? -1 : 0}
                    aria-label={generated
                      ? undefined
                      : `${m.offsetMs()} ${track.name}`}
                    aria-valuemin={generated ? undefined : -60000}
                    aria-valuemax={generated ? undefined : 600000}
                    aria-valuenow={generated
                      ? undefined
                      : Math.round(clip.start * 1000)}
                    data-track-clip={clip.id}
                    data-selected={selectedClip?.trackId === track.id &&
                    selectedClip?.clipId === clip.id
                      ? "true"
                      : undefined}
                    onpointerdown={(event) =>
                      startClipDrag(event, track, clip, "move")}
                    onpointermove={(event) => moveClipDrag(event, track, clip)}
                    onpointerup={(event) => endClipDrag(event, track, clip)}
                    onkeydown={(event) => handleClipKeydown(event, track, clip)}
                    style={`left: ${leftPx}px; width: ${widthPx}px; touch-action: pan-y;`}
                    class={`group absolute top-2 bottom-2 flex ${generated ? "cursor-default" : "cursor-grab active:cursor-grabbing"} flex-col overflow-hidden rounded-lg border select-none ${palette.clip} ${
                      audible ? "" : "opacity-40"
                    } ${
                      (selectedClip?.trackId === track.id &&
                        selectedClip?.clipId === clip.id) ||
                      (activeDrag?.trackId === track.id &&
                        activeDrag?.clipId === clip.id)
                        ? "ring-2 ring-brand-500 shadow-md"
                        : ""
                    }`}
                  >
                    <div
                      class={`flex shrink-0 items-center justify-between gap-2 px-2 py-0.5 text-[10px] font-semibold ${palette.header}`}
                    >
                      <span class="truncate">{track.name}</span>
                      <span class="shrink-0 font-mono tabular-nums opacity-85">
                        {activeDrag?.trackId === track.id &&
                        activeDrag?.clipId === clip.id
                          ? activeDrag.liveLabel
                          : formatTimePrecise(clip.duration)}
                      </span>
                    </div>

                    <div class="relative min-h-0 flex-1">
                      <WaveformCanvas
                        {envelope}
                        {widthPx}
                        peakColor={palette.peakColor}
                        rmsColor={palette.rmsColor}
                      />
                    </div>

                    {#if !generated}
                      <!-- Left trim handle -->
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`${m.trimClipStart()} ${track.name}`}
                        title={m.trimClipStart()}
                        data-clip-trim-start={clip.id}
                        onpointerdown={(event) =>
                          startClipDrag(event, track, clip, "trim-start")}
                        onpointermove={(event) =>
                          moveClipDrag(event, track, clip)}
                        onpointerup={(event) => endClipDrag(event, track, clip)}
                        class="absolute top-0 bottom-0 left-0 z-10 flex w-2.5 cursor-ew-resize items-center justify-center bg-black/0 transition-colors hover:bg-black/15 dark:hover:bg-white/20"
                      >
                        <span
                          class="h-5 w-0.5 rounded-full bg-current opacity-40 group-hover:opacity-80"
                        ></span>
                      </div>

                      <!-- Right trim handle -->
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`${m.trimClipEnd()} ${track.name}`}
                        title={m.trimClipEnd()}
                        data-clip-trim-end={clip.id}
                        onpointerdown={(event) =>
                          startClipDrag(event, track, clip, "trim-end")}
                        onpointermove={(event) =>
                          moveClipDrag(event, track, clip)}
                        onpointerup={(event) => endClipDrag(event, track, clip)}
                        class="absolute top-0 right-0 bottom-0 z-10 flex w-2.5 cursor-ew-resize items-center justify-center bg-black/0 transition-colors hover:bg-black/15 dark:hover:bg-white/20"
                      >
                        <span
                          class="h-5 w-0.5 rounded-full bg-current opacity-40 group-hover:opacity-80"
                        ></span>
                      </div>
                    {/if}
                  </div>
                {/each}

                {#if !track.loaded}
                  <div
                    class={`pointer-events-none absolute top-1 left-1 z-20 rounded-sm px-1.5 py-0.5 text-[10px] font-medium shadow-sm ${
                      track.error
                        ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200"
                        : "bg-white/90 text-neutral-600 dark:bg-neutral-900/90 dark:text-neutral-300"
                    }`}
                  >
                    {track.error
                      ? track.generated
                        ? m.generatedScoreRenderError()
                        : m.error()
                      : m.loading()}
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
      <span>
        {onlyGeneratedTracks ? m.generatedScoreEditHint() : m.dawEditHint()}
      </span>
      <span>{m.localOnlyNotice()}</span>
    </footer>
  </div>
{/if}
