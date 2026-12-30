<script lang="ts">
  import { onMount, untrack } from "svelte";
  import {
    abcScoreSystemIndexAt,
    prepareAbcForRender,
    rewriteAbcTuneChords,
    type AbcScoreSystemRange,
  } from "./abc.js";
  import { loadAbcjs } from "./abcjs-loader.js";
  import {
    SCORE_ZOOM_DEFAULT,
    scoreAbcWrap,
    scoreEngravingWidth,
    scoreMetadataFontFormat,
    type Notation,
  } from "./song-layout.js";
  import * as m from "./paraglide/messages.js";

  interface Props {
    source: string;
    transposition?: number;
    displayNotation?: Notation;
    scoreZoom?: number;
    paginateSystems?: boolean;
    sourcePosition?: number;
    onSelectPosition?: (position: number) => void;
    onSystemsChange?: (systems: AbcScoreSystemRange[]) => void;
  }

  let {
    source,
    transposition = 0,
    displayNotation,
    scoreZoom = SCORE_ZOOM_DEFAULT,
    paginateSystems = false,
    sourcePosition,
    onSelectPosition,
    onSystemsChange,
  }: Props = $props();

  interface AbcTuneElementLike {
    startChar?: number;
    endChar?: number;
  }

  interface AbcTuneLike {
    lines?: Array<{
      staff?: Array<{
        voices?: Array<AbcTuneElementLike[]>;
      }>;
    }>;
  }

  function tuneSystemRanges(tune: unknown): AbcScoreSystemRange[] {
    const parsed = tune as AbcTuneLike;
    const ranges: AbcScoreSystemRange[] = [];
    for (const line of parsed.lines ?? []) {
      let start = Number.POSITIVE_INFINITY;
      let end = Number.NEGATIVE_INFINITY;
      for (const staff of line.staff ?? []) {
        for (const voice of staff.voices ?? []) {
          for (const element of voice) {
            if (
              typeof element.startChar !== "number" ||
              element.startChar < 0 ||
              typeof element.endChar !== "number" ||
              element.endChar < element.startChar
            )
              continue;
            start = Math.min(start, element.startChar);
            end = Math.max(end, element.endChar);
          }
        }
      }
      if (Number.isFinite(start) && Number.isFinite(end))
        ranges.push({ start, end });
    }
    return ranges;
  }

  function alignSystemRanges(
    tuneRanges: readonly (AbcScoreSystemRange[] | undefined)[],
    systemCount: number,
  ): AbcScoreSystemRange[] {
    const rangesByTune = tuneRanges.filter(
      (ranges): ranges is AbcScoreSystemRange[] => Array.isArray(ranges),
    );
    const flattened = rangesByTune.flat();
    if (flattened.length === systemCount) return flattened;
    if (flattened.length + rangesByTune.length !== systemCount) return [];
    const aligned: AbcScoreSystemRange[] = [];
    for (const ranges of rangesByTune) {
      const firstMusicPosition = ranges[0]?.start ?? 0;
      aligned.push(
        { start: firstMusicPosition, end: firstMusicPosition },
        ...ranges,
      );
    }
    return aligned;
  }

  let container: HTMLDivElement | undefined = $state();
  let renderError = $state(false);
  let rendered = $state(false);
  let availableWidth = $state(500);
  let systemRanges = $state<AbcScoreSystemRange[]>([]);
  let renderGeneration = 0;

  onMount(() => {
    const target = container;
    if (!target) return;
    const measuredElement = target.parentElement ?? target;
    const updateWidth = () => {
      const width = Math.floor(
        measuredElement.clientWidth || target.clientWidth,
      );
      const pageMargin = Number.parseFloat(
        window.getComputedStyle(target).getPropertyValue("--page-x-margin"),
      );
      const reservedWidth =
        Number.isFinite(pageMargin) && pageMargin > 0 ? pageMargin * 2 : 0;
      if (width > 0)
        availableWidth = Math.max(120, width - Math.floor(reservedWidth));
    };
    const observer = new window.ResizeObserver(updateWidth);
    observer.observe(measuredElement);
    updateWidth();
    return () => observer.disconnect();
  });

  function systemFromEvent(event: Event): HTMLElement | undefined {
    if (!(event.target instanceof Element)) return undefined;
    const system = event.target.closest<HTMLElement>(".abc-score-system");
    return system && container?.contains(system) ? system : undefined;
  }

  function selectSystemPosition(system: HTMLElement) {
    if (!onSelectPosition) return;
    const position = Number(system.dataset.scoreStart);
    if (Number.isInteger(position) && position >= 0) onSelectPosition(position);
  }

  function handleScoreClick(event: MouseEvent) {
    const system = systemFromEvent(event);
    if (system) selectSystemPosition(system);
  }

  function handleScoreKeydown(event: KeyboardEvent) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const system = systemFromEvent(event);
    if (!system) return;
    event.preventDefault();
    selectSystemPosition(system);
  }

  $effect(() => {
    const target = container;
    const rawSource = source;
    const shift = transposition;
    const notation = displayNotation;
    const currentScoreZoom = scoreZoom;
    const width = availableWidth;
    const paginated = paginateSystems;
    if (!target || !rawSource.trim()) {
      rendered = false;
      renderError = false;
      systemRanges = [];
      untrack(() => onSystemsChange?.([]));
      return;
    }

    const generation = ++renderGeneration;
    const timer = window.setTimeout(() => {
      const { abc, chordOutputNotation } = prepareAbcForRender(
        rawSource,
        notation,
      );
      void loadAbcjs()
        .then((abcjs) => {
          if (generation !== renderGeneration || !target.isConnected) return;
          target.innerHTML = "";
          const tuneRanges: AbcScoreSystemRange[][] = [];
          let nextTunePositionOffset = 0;
          const tuneOutputs = Array.from(
            { length: Math.max(1, abcjs.numberOfTunes(abc)) },
            () => {
              const output = document.createElement("div");
              output.className = "abc-score-tune";
              target.appendChild(output);
              return output;
            },
          );
          abcjs.renderAbc(
            tuneOutputs as unknown as Parameters<typeof abcjs.renderAbc>[0],
            abc,
            {
              add_classes: true,
              visualTranspose: shift,
              staffwidth: Math.max(
                1,
                scoreEngravingWidth(width, currentScoreZoom),
              ),
              format: scoreMetadataFontFormat(currentScoreZoom),
              oneSvgPerLine: true,
              selectTypes: false,
              wrap: scoreAbcWrap(width),
              paddingtop: 4,
              paddingbottom: 8,
              paddingleft: 0,
              paddingright: 0,
              afterParsing(tune, tuneNumber, tuneSource) {
                rewriteAbcTuneChords(tune, chordOutputNotation);
                // abcjs reports positions relative to each tune after wrapping.
                const tunePositionOffset = nextTunePositionOffset;
                nextTunePositionOffset += tuneSource.length + 1;
                tuneRanges[tuneNumber] = tuneSystemRanges(tune).map(
                  (range) => ({
                    start: range.start + tunePositionOffset,
                    end: range.end + tunePositionOffset,
                  }),
                );
                return tune;
              },
            },
          );
          for (const tuneOutput of tuneOutputs) {
            tuneOutput.style.height = "auto";
            tuneOutput.style.overflow = "visible";
          }
          const systems = Array.from(
            target.querySelectorAll<HTMLDivElement>("div"),
          ).filter(
            (child) => child.firstElementChild?.tagName.toLowerCase() === "svg",
          );
          const alignedRanges = alignSystemRanges(tuneRanges, systems.length);
          for (const [index, system] of systems.entries()) {
            system.classList.add("abc-score-system");
            system.style.width = `${width}px`;
            system.style.height = "auto";
            const svg = system.firstElementChild;
            if (svg instanceof Element) {
              const svgElement = svg as Element & {
                style: { width: string; height: string };
              };
              svgElement.style.width = `${width}px`;
              svgElement.style.height = "auto";
            }
            if (paginated) system.dataset.pageItem = "";
            else delete system.dataset.pageItem;
            const range = alignedRanges[index];
            if (range) {
              system.dataset.scoreStart = String(range.start);
              system.dataset.scoreEnd = String(range.end);
            } else {
              delete system.dataset.scoreStart;
              delete system.dataset.scoreEnd;
            }
          }
          systemRanges = alignedRanges;
          untrack(() => onSystemsChange?.(alignedRanges));
          renderError = systems.length === 0;
          rendered = !renderError;
        })
        .catch(() => {
          if (generation !== renderGeneration) return;
          systemRanges = [];
          untrack(() => onSystemsChange?.([]));
          renderError = true;
          rendered = false;
        });
    }, 120);

    return () => window.clearTimeout(timer);
  });

  $effect(() => {
    const target = container;
    if (!target) return;
    const position = sourcePosition;
    const ranges = systemRanges;
    const activeIndex =
      position === undefined ? -1 : abcScoreSystemIndexAt(ranges, position);
    const systems = Array.from(
      target.querySelectorAll<HTMLElement>(".abc-score-system"),
    );
    const interactive =
      Boolean(onSelectPosition) &&
      ranges.length > 0 &&
      ranges.length === systems.length;
    for (const [index, system] of systems.entries()) {
      const active = index === activeIndex;
      system.classList.toggle("abc-score-live", active);
      if (active) {
        system.dataset.liveScorePosition = "true";
        system.dataset.livePosition = String(position);
        system.setAttribute("aria-current", "true");
      } else {
        delete system.dataset.liveScorePosition;
        delete system.dataset.livePosition;
        system.removeAttribute("aria-current");
      }
      if (interactive) {
        system.role = "button";
        system.tabIndex = 0;
        system.setAttribute("aria-label", m.setLiveScorePosition());
      } else {
        system.removeAttribute("role");
        system.removeAttribute("tabindex");
        system.removeAttribute("aria-label");
      }
    }
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class={{
    "abc-score": true,
    "abc-score-selectable":
      Boolean(onSelectPosition) && systemRanges.length > 0,
  }}
  data-abc-score
  data-abc-rendered={rendered ? "true" : undefined}
  onclick={handleScoreClick}
  onkeydown={handleScoreKeydown}
>
  <div
    bind:this={container}
    class={rendered ? "" : "min-h-12"}
    aria-hidden={renderError ? "true" : undefined}
  ></div>
  {#if renderError}
    <p class="text-xs text-red-600 dark:text-red-400" role="alert">
      {m.abcRenderError()}
    </p>
    <pre
      class="mt-1 whitespace-pre-wrap font-mono text-xs text-neutral-600 dark:text-neutral-300">{source}</pre>
  {/if}
</div>

<style>
  .abc-score {
    width: 100%;
    min-width: 0;
  }

  :global(.paged-view) .abc-score {
    height: 100%;
  }

  .abc-score :global(.abc-score-system) {
    width: max-content;
    max-width: 100%;
    overflow: hidden;
  }

  .abc-score-selectable :global(.abc-score-system) {
    cursor: pointer;
    border-radius: 0.5rem;
    transition: background-color 120ms ease;
  }

  .abc-score-selectable :global(.abc-score-system:hover) {
    background: color-mix(in srgb, #9333ea 5%, transparent);
  }

  .abc-score-selectable :global(.abc-score-system:focus-visible) {
    outline: 2px solid #9333ea;
    outline-offset: 2px;
  }

  .abc-score :global(.abc-score-live),
  .abc-score-selectable :global(.abc-score-live:hover) {
    background: color-mix(in srgb, var(--color-brand-600) 18%, transparent);
    box-shadow:
      inset 0.25rem 0 0 var(--color-brand-600),
      inset 0 0 0 1px var(--color-brand-600);
  }

  :global(.dark) .abc-score :global(.abc-score-live),
  :global(.dark) .abc-score-selectable :global(.abc-score-live:hover) {
    background: color-mix(in srgb, var(--color-brand-500) 34%, transparent);
    box-shadow:
      inset 0.25rem 0 0 var(--color-brand-300),
      inset 0 0 0 1px var(--color-brand-400);
  }

  .abc-score :global(.abc-score-system svg) {
    display: block;
    max-width: 100%;
    height: auto;
    color: inherit;
  }
</style>
