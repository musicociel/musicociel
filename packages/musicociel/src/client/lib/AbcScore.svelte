<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { prepareAbcForRender, rewriteAbcTuneChords } from "./abc.js";
  import type { AbcScoreSystemRange } from "./abc.js";
  import { loadAbcjs } from "./abcjs-loader.js";
  import {
    SCORE_ZOOM_DEFAULT,
    scoreAbcWrap,
    scoreEngravingWidth,
    scoreMetadataFontFormat,
    type Notation,
  } from "./song-layout.js";
  import {
    abcScoreAnchorOverlapsSystem,
    abcScoreSectionsAtPosition,
    abcScoreSectionsForEndWords,
    abcScoreSlideAnchors,
    abcScoreSystemOverlapsMusicPosition,
    type AbcScoreMusicPosition,
    type AbcScoreSlideAnchor,
    type AbcScoreSlideRange,
  } from "../../core/abc-score-sync.js";
  import * as m from "./paraglide/messages.js";

  interface Props {
    source: string;
    transposition?: number;
    displayNotation?: Notation;
    scoreZoom?: number;
    paginateSystems?: boolean;
    slideRanges?: AbcScoreSlideRange[];
    activeSection?: number;
    onSelectSection?: (section: number) => void;
    playbackPositions?: AbcScoreMusicPosition[];
    onSelectPlaybackPosition?: (position: AbcScoreMusicPosition) => void;
    onSlideAnchorsChange?: (anchors: AbcScoreSlideAnchor[]) => void;
    onSystemsChange?: (systems: AbcScoreSystemRange[]) => void;
  }

  let {
    source,
    transposition = 0,
    displayNotation,
    scoreZoom = SCORE_ZOOM_DEFAULT,
    paginateSystems = false,
    slideRanges = [],
    activeSection,
    onSelectSection,
    playbackPositions = [],
    onSelectPlaybackPosition,
    onSlideAnchorsChange,
    onSystemsChange,
  }: Props = $props();

  interface AbcTuneElementLike {
    startChar?: number;
    endChar?: number;
    lyric?: Array<{ syllable?: string }>;
    abselem?: {
      elemset?: Element[];
    };
  }

  interface AbcTuneLike {
    lines?: Array<{
      staff?: Array<{
        voices?: Array<AbcTuneElementLike[]>;
      }>;
    }>;
  }

  interface AbcVoiceReference {
    staff: number;
    voice: number;
  }

  function positioned(element: AbcTuneElementLike): boolean {
    return (
      typeof element.startChar === "number" &&
      element.startChar >= 0 &&
      typeof element.endChar === "number" &&
      element.endChar >= element.startChar
    );
  }

  function flattenedVoiceIndexes(tune: AbcTuneLike): Record<string, number> {
    const indexes: Record<string, number> = {};
    for (const line of tune.lines ?? []) {
      for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
        for (const [voiceIndex, voice] of (staff.voices ?? []).entries()) {
          const key = `${staffIndex}:${voiceIndex}`;
          if (indexes[key] === undefined && voice.length > 0) {
            indexes[key] = Object.keys(indexes).length;
          }
        }
      }
    }
    return indexes;
  }

  function referenceVoice(tune: AbcTuneLike): AbcVoiceReference | undefined {
    const voices: Array<
      AbcVoiceReference & { positionedCount: number; hasLyrics: boolean }
    > = [];
    for (const line of tune.lines ?? []) {
      for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
        for (const [voiceIndex, voice] of (staff.voices ?? []).entries()) {
          let voiceStats = voices.find(
            (item) => item.staff === staffIndex && item.voice === voiceIndex,
          );
          if (!voiceStats) {
            voiceStats = {
              staff: staffIndex,
              voice: voiceIndex,
              positionedCount: 0,
              hasLyrics: false,
            };
            voices.push(voiceStats);
          }
          for (const element of voice) {
            if (positioned(element)) voiceStats.positionedCount += 1;
            if (element.lyric?.some((syllable) => syllable.syllable?.trim()))
              voiceStats.hasLyrics = true;
          }
        }
      }
    }
    const lyricVoice = voices.find(
      (item) => item.hasLyrics && item.positionedCount > 0,
    );
    if (lyricVoice) return lyricVoice;
    return voices.find((item) => item.positionedCount > 0);
  }

  function tuneSystemRanges(tune: unknown): AbcScoreSystemRange[] {
    const parsed = tune as AbcTuneLike;
    const reference = referenceVoice(parsed);
    const voiceRange = (voice: readonly AbcTuneElementLike[]) => {
      let start = Number.POSITIVE_INFINITY;
      let end = Number.NEGATIVE_INFINITY;
      for (const element of voice) {
        if (!positioned(element)) continue;
        start = Math.min(start, element.startChar!);
        end = Math.max(end, element.endChar!);
      }
      return Number.isFinite(start) && Number.isFinite(end)
        ? { start, end }
        : undefined;
    };
    const ranges: AbcScoreSystemRange[] = [];
    for (const line of parsed.lines ?? []) {
      const allVoices = (line.staff ?? []).flatMap(
        (staff) => staff.voices ?? [],
      );
      const parts = allVoices
        .flatMap((voice) => voice)
        .filter(positioned)
        .map((element) => ({
          start: element.startChar!,
          end: element.endChar!,
        }))
        .sort((left, right) => left.start - right.start);
      const referenceParts = (
        reference
          ? [line.staff?.[reference.staff]?.voices?.[reference.voice] ?? []]
          : allVoices
      )
        .map(voiceRange)
        .filter((part) => part !== undefined);
      const primaryParts = referenceParts.length ? referenceParts : parts;
      const start = Math.min(...primaryParts.map((part) => part.start));
      const end = Math.max(...primaryParts.map((part) => part.end));
      if (Number.isFinite(start) && Number.isFinite(end))
        ranges.push({ start, end, parts });
    }
    return ranges;
  }

  function alignTuneSystemRanges(
    systems: readonly HTMLElement[],
    ranges: readonly AbcScoreSystemRange[],
    tuneIndex: number,
  ): AbcScoreSystemRange[] {
    let musicIndex = 0;
    let endWordIndex = 0;
    return systems.map((system) => {
      const musicRange = system.querySelector(".abcjs-staff")
        ? ranges[musicIndex++]
        : undefined;
      const nextRange = ranges[musicIndex];
      const previousRange = ranges[musicIndex - 1];
      const fallbackPosition = musicRange
        ? 0
        : (nextRange?.start ?? previousRange?.end ?? 0);
      const range: AbcScoreSystemRange = musicRange
        ? { ...musicRange, tuneIndex }
        : {
            start: fallbackPosition,
            end: fallbackPosition,
            tuneIndex,
          };
      const endWordCount = system.querySelectorAll(
        'text[data-name="unalignedWords"]',
      ).length;
      if (endWordCount) {
        range.endWordStart = endWordIndex;
        range.endWordEnd = endWordIndex + endWordCount;
        endWordIndex += endWordCount;
      }
      return range;
    });
  }

  let container: HTMLDivElement | undefined = $state();
  let renderError = $state(false);
  let rendered = $state(false);
  let availableWidth = $state(500);
  let systemRanges = $state<AbcScoreSystemRange[]>([]);
  let renderGeneration = 0;

  const preparedScore = $derived(prepareAbcForRender(source, displayNotation));
  const slideAnchors = $derived(
    abcScoreSlideAnchors(preparedScore.abc, slideRanges),
  );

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

  $effect(() => {
    const anchors = slideAnchors;
    untrack(() => onSlideAnchorsChange?.(anchors));
  });

  function annotateCandidate(
    element: Element,
    candidates: readonly number[],
    className: string,
    keyboardSelectable = true,
  ) {
    if (!candidates.length) return;
    element.classList.add(className);
    element.setAttribute("data-slide-candidates", candidates.join(" "));
    if (candidates.length !== 1) {
      element.setAttribute("data-slide-ambiguous", "true");
      return;
    }
    element.setAttribute("data-slide-section", String(candidates[0]));
    if (!onSelectSection) return;
    element.classList.add("abc-score-clickable");
    element.setAttribute("data-score-select", "true");
    if (!keyboardSelectable) return;
    element.setAttribute("role", "button");
    element.setAttribute("tabindex", "0");
    element.setAttribute(
      "aria-label",
      m.selectScoreSlide({ number: candidates[0]! + 1 }),
    );
  }

  function annotateRenderedScore(tunes: readonly unknown[]) {
    for (const [tuneIndex, tuneValue] of tunes.entries()) {
      const tune = tuneValue as AbcTuneLike;
      const tuneOutput =
        container?.querySelectorAll(".abc-score-tune")[tuneIndex];
      for (const [endWordIndex, text] of (
        tuneOutput?.querySelectorAll('text[data-name="unalignedWords"]') ?? []
      ).entries()) {
        annotateCandidate(
          text,
          abcScoreSectionsForEndWords(slideAnchors, tuneIndex, endWordIndex),
          "abc-score-lyric-candidate",
        );
      }
      const voiceIndexes = flattenedVoiceIndexes(tune);
      for (const line of tune.lines ?? []) {
        for (const [staffIndex, staff] of (line.staff ?? []).entries()) {
          for (const [voiceIndex, voice] of (staff.voices ?? []).entries()) {
            const flattenedVoiceIndex =
              voiceIndexes[`${staffIndex}:${voiceIndex}`];
            for (const element of voice) {
              if (!positioned(element)) continue;
              const position = {
                tuneIndex,
                startChar: element.startChar!,
                endChar: element.endChar!,
                ...(flattenedVoiceIndex !== undefined
                  ? { voiceIndex: flattenedVoiceIndex }
                  : {}),
              };
              const candidates = abcScoreSectionsAtPosition(
                slideAnchors,
                position,
              );
              const instrumentalCandidates = abcScoreSectionsAtPosition(
                slideAnchors,
                position,
                null,
              );
              for (const graphic of element.abselem?.elemset ?? []) {
                graphic.setAttribute("data-score-note-position", "true");
                graphic.setAttribute("data-score-note-tune", String(tuneIndex));
                graphic.setAttribute(
                  "data-score-note-start",
                  String(element.startChar),
                );
                graphic.setAttribute(
                  "data-score-note-end",
                  String(element.endChar),
                );
                if (flattenedVoiceIndex !== undefined)
                  graphic.setAttribute(
                    "data-score-note-voice",
                    String(flattenedVoiceIndex),
                  );
                annotateCandidate(
                  graphic,
                  candidates,
                  "abc-score-note-candidate",
                  instrumentalCandidates.length > 0,
                );
                if (instrumentalCandidates.length)
                  graphic.setAttribute(
                    "data-slide-instrumental-candidates",
                    instrumentalCandidates.join(" "),
                  );
                for (const text of graphic.querySelectorAll(
                  'text[data-name="lyric"]',
                )) {
                  for (const [lyricIndex, tspan] of text
                    .querySelectorAll("tspan")
                    .entries()) {
                    annotateCandidate(
                      tspan,
                      abcScoreSectionsAtPosition(
                        slideAnchors,
                        position,
                        lyricIndex,
                      ),
                      "abc-score-lyric-candidate",
                    );
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  function candidateElementFromEvent(event: Event): Element | undefined {
    if (!(event.target instanceof Element)) return undefined;
    const element = event.target.closest("[data-slide-section]");
    return element && container?.contains(element) ? element : undefined;
  }

  function selectCandidate(element: Element) {
    if (!onSelectSection) return;
    const section = Number(element.getAttribute("data-slide-section"));
    if (Number.isInteger(section) && section >= 0) onSelectSection(section);
  }

  function noteElementFromEvent(event: Event): Element | undefined {
    if (!(event.target instanceof Element)) return undefined;
    const element = event.target.closest("[data-score-note-position]");
    return element && container?.contains(element) ? element : undefined;
  }

  function playbackPositionForNote(
    element: Element,
  ): AbcScoreMusicPosition | undefined {
    const tuneIndex = Number(element.getAttribute("data-score-note-tune"));
    const startChar = Number(element.getAttribute("data-score-note-start"));
    const endChar = Number(element.getAttribute("data-score-note-end"));
    const voiceValue = element.getAttribute("data-score-note-voice");
    const voiceIndex = voiceValue === null ? Number.NaN : Number(voiceValue);
    if (
      !Number.isInteger(tuneIndex) ||
      tuneIndex < 0 ||
      !Number.isInteger(startChar) ||
      startChar < 0 ||
      !Number.isInteger(endChar) ||
      endChar < startChar
    )
      return undefined;
    return {
      tuneIndex,
      startChar,
      endChar,
      ...(Number.isInteger(voiceIndex) && voiceIndex >= 0
        ? { voiceIndex }
        : {}),
    };
  }

  function systemFromEvent(event: Event): HTMLElement | undefined {
    if (!(event.target instanceof Element)) return undefined;
    const system = event.target.closest<HTMLElement>(".abc-score-system");
    return system && container?.contains(system) ? system : undefined;
  }

  function playbackPositionForSystem(
    system: HTMLElement,
  ): AbcScoreMusicPosition | undefined {
    const tuneIndex = Number(system.dataset.scoreTune);
    const startChar = Number(system.dataset.scoreStart);
    const endChar = Number(system.dataset.scoreEnd);
    if (
      !Number.isInteger(tuneIndex) ||
      tuneIndex < 0 ||
      !Number.isInteger(startChar) ||
      startChar < 0 ||
      !Number.isInteger(endChar) ||
      endChar < startChar
    )
      return undefined;
    return { tuneIndex, startChar, endChar };
  }

  function selectPlaybackSystem(system: HTMLElement) {
    if (!onSelectPlaybackPosition) return;
    const position = playbackPositionForSystem(system);
    if (position) onSelectPlaybackPosition(position);
  }

  function handleScoreClick(event: MouseEvent) {
    const note = noteElementFromEvent(event);
    if (note && onSelectPlaybackPosition) {
      const position = playbackPositionForNote(note);
      if (position) {
        onSelectPlaybackPosition(position);
        return;
      }
    }
    const element = candidateElementFromEvent(event);
    if (element && onSelectSection) {
      selectCandidate(element);
      return;
    }
    const system = systemFromEvent(event);
    if (system) selectPlaybackSystem(system);
  }

  function handleScoreKeydown(event: KeyboardEvent) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const element = candidateElementFromEvent(event);
    if (element && onSelectSection) {
      event.preventDefault();
      selectCandidate(element);
      return;
    }
    const system = systemFromEvent(event);
    if (!system || event.target !== system) return;
    event.preventDefault();
    selectPlaybackSystem(system);
  }

  $effect(() => {
    const target = container;
    const abc = preparedScore.abc;
    const chordOutputNotation = preparedScore.chordOutputNotation;
    const shift = transposition;
    const currentScoreZoom = scoreZoom;
    const width = availableWidth;
    const paginated = paginateSystems;
    void slideAnchors;
    if (!target || !abc.trim()) {
      rendered = false;
      renderError = false;
      systemRanges = [];
      untrack(() => onSystemsChange?.([]));
      return;
    }

    const generation = ++renderGeneration;
    const timer = window.setTimeout(() => {
      void loadAbcjs()
        .then((abcjs) => {
          if (generation !== renderGeneration || !target.isConnected) return;
          target.innerHTML = "";
          const tuneRanges: AbcScoreSystemRange[][] = [];
          const tuneOutputs = Array.from(
            { length: Math.max(1, abcjs.numberOfTunes(abc)) },
            () => {
              const output = document.createElement("div");
              output.className = "abc-score-tune";
              target.appendChild(output);
              return output;
            },
          );
          const renderedTunes = abcjs.renderAbc(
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
              afterParsing(tune, tuneNumber) {
                rewriteAbcTuneChords(tune, chordOutputNotation);
                tuneRanges[tuneNumber] = tuneSystemRanges(tune).map(
                  (range) => ({
                    ...range,
                    tuneIndex: tuneNumber,
                  }),
                );
                return tune;
              },
            },
          ) as unknown as unknown[];
          const tuneSystems = tuneOutputs.map((output) =>
            Array.from(output.children).filter(
              (child): child is HTMLElement =>
                child instanceof HTMLElement &&
                child.firstElementChild?.tagName.toLowerCase() === "svg",
            ),
          );
          for (const tuneOutput of tuneOutputs) {
            tuneOutput.style.height = "auto";
            tuneOutput.style.overflow = "visible";
          }
          annotateRenderedScore(renderedTunes);
          const systems = tuneSystems.flat();
          const alignedRanges = tuneSystems.flatMap((items, tuneIndex) =>
            alignTuneSystemRanges(
              items,
              tuneRanges[tuneIndex] ?? [],
              tuneIndex,
            ),
          );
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
              if (range.tuneIndex !== undefined)
                system.dataset.scoreTune = String(range.tuneIndex);
              if (range.endWordStart !== undefined)
                system.dataset.endWordStart = String(range.endWordStart);
              if (range.endWordEnd !== undefined)
                system.dataset.endWordEnd = String(range.endWordEnd);
            } else {
              delete system.dataset.scoreStart;
              delete system.dataset.scoreEnd;
              delete system.dataset.scoreTune;
              delete system.dataset.endWordStart;
              delete system.dataset.endWordEnd;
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
    const active = activeSection;
    const ranges = systemRanges;
    const anchors = slideAnchors;
    void rendered;
    const activeAnchors = anchors.filter((item) => item.section === active);
    const systems = Array.from(
      target.querySelectorAll<HTMLElement>(".abc-score-system"),
    );
    for (const [index, system] of systems.entries()) {
      const range = ranges[index];
      const systemActive =
        range !== undefined &&
        activeAnchors.some((item) =>
          abcScoreAnchorOverlapsSystem(item.anchor, range),
        );
      system.classList.toggle("abc-score-live", systemActive);
      if (systemActive && active !== undefined) {
        system.dataset.liveSlideSection = String(active);
        system.setAttribute("aria-current", "true");
      } else {
        delete system.dataset.liveSlideSection;
        system.removeAttribute("aria-current");
      }
    }

    for (const element of target.querySelectorAll("[data-slide-candidates]")) {
      const candidates = (element.getAttribute("data-slide-candidates") ?? "")
        .split(" ")
        .filter(Boolean)
        .map(Number);
      const elementActive = active !== undefined && candidates.includes(active);
      const lyric = element.classList.contains("abc-score-lyric-candidate");
      element.classList.toggle("abc-score-slide-text", elementActive && lyric);
      const instrumentalCandidates = (
        element.getAttribute("data-slide-instrumental-candidates") ?? ""
      )
        .split(" ")
        .filter(Boolean)
        .map(Number);
      element.classList.toggle(
        "abc-score-slide-music",
        !lyric &&
          active !== undefined &&
          instrumentalCandidates.includes(active),
      );
    }
  });

  $effect(() => {
    const target = container;
    if (!target) return;
    const positions = playbackPositions;
    const ranges = systemRanges;
    const selectable = Boolean(onSelectPlaybackPosition) && !onSelectSection;
    void rendered;
    const systems = Array.from(
      target.querySelectorAll<HTMLElement>(".abc-score-system"),
    );
    for (const [index, system] of systems.entries()) {
      const range = ranges[index];
      const playbackActive =
        positions.length > 0 &&
        range !== undefined &&
        positions.some((position) =>
          abcScoreSystemOverlapsMusicPosition(range, position),
        );
      system.classList.toggle("abc-score-playback", playbackActive);
      if (playbackActive) {
        system.dataset.liveScorePosition = "true";
      } else {
        delete system.dataset.liveScorePosition;
      }
      system.classList.toggle("abc-score-playback-selectable", selectable);
      if (selectable) {
        system.setAttribute("role", "button");
        system.setAttribute("tabindex", "0");
        system.setAttribute("aria-label", m.seekScorePlaybackPosition());
      } else {
        system.removeAttribute("role");
        system.removeAttribute("tabindex");
        system.removeAttribute("aria-label");
      }
    }

    for (const element of target.querySelectorAll(
      "[data-score-note-position]",
    )) {
      const notePosition = playbackPositionForNote(element);
      const active =
        notePosition !== undefined &&
        positions.some(
          (position) =>
            position.tuneIndex === notePosition.tuneIndex &&
            position.startChar < notePosition.endChar &&
            position.endChar > notePosition.startChar &&
            (position.voiceIndex === undefined ||
              notePosition.voiceIndex === undefined ||
              position.voiceIndex === notePosition.voiceIndex),
        );
      element.classList.toggle("abc-score-playing-note", active);
      if (active) element.setAttribute("data-playing-note", "true");
      else element.removeAttribute("data-playing-note");
    }
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="abc-score"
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
    border-radius: 0.5rem;
    transition: background-color 120ms ease;
  }

  .abc-score :global(.abc-score-clickable) {
    cursor: pointer;
  }

  .abc-score :global(.abc-score-clickable:focus-visible) {
    outline: 2px solid var(--color-brand-600);
    outline-offset: 2px;
  }

  .abc-score :global(.abc-score-live) {
    background: color-mix(in srgb, var(--color-brand-600) 4%, transparent);
    box-shadow: inset 0.2rem 0 0
      color-mix(in srgb, var(--color-brand-600) 55%, transparent);
  }

  :global(.dark) .abc-score :global(.abc-score-live) {
    background: color-mix(in srgb, var(--color-brand-500) 8%, transparent);
    box-shadow: inset 0.2rem 0 0
      color-mix(in srgb, var(--color-brand-300) 65%, transparent);
  }

  .abc-score :global(.abc-score-playback) {
    outline: 2px solid
      color-mix(in srgb, var(--color-rose-600) 78%, transparent);
    outline-offset: -2px;
    background: color-mix(in srgb, var(--color-rose-600) 5%, transparent);
  }

  :global(.dark) .abc-score :global(.abc-score-playback) {
    outline-color: color-mix(in srgb, var(--color-rose-300) 82%, transparent);
    background: color-mix(in srgb, var(--color-rose-500) 9%, transparent);
  }

  .abc-score :global(.abc-score-playback-selectable) {
    cursor: pointer;
  }

  .abc-score :global(.abc-score-playback-selectable:focus-visible) {
    outline: 2px solid var(--color-rose-600);
    outline-offset: 2px;
  }

  .abc-score
    :global(.abc-score-playing-note :where(path, line, polyline, polygon)) {
    fill: color-mix(in srgb, var(--color-rose-600) 92%, transparent);
    stroke: color-mix(in srgb, var(--color-rose-600) 92%, transparent);
  }

  .abc-score :global(.abc-score-playing-note:is(text, tspan)) {
    fill: color-mix(in srgb, var(--color-rose-600) 92%, transparent);
    font-weight: 700;
  }

  :global(.dark)
    .abc-score
    :global(.abc-score-playing-note :where(path, line, polyline, polygon)) {
    fill: color-mix(in srgb, var(--color-rose-300) 94%, transparent);
    stroke: color-mix(in srgb, var(--color-rose-300) 94%, transparent);
  }

  :global(.dark) .abc-score :global(.abc-score-playing-note:is(text, tspan)) {
    fill: color-mix(in srgb, var(--color-rose-300) 94%, transparent);
  }

  .abc-score :global(.abc-score-slide-text) {
    fill: var(--color-brand-600);
    text-decoration-line: underline;
    text-decoration-thickness: 0.1em;
    text-underline-offset: 0.16em;
  }

  :global(.dark) .abc-score :global(.abc-score-slide-text) {
    fill: var(--color-brand-300);
  }

  .abc-score
    :global(.abc-score-slide-music :where(path, line, polyline, polygon)) {
    fill: color-mix(in srgb, var(--color-brand-600) 82%, transparent);
    stroke: color-mix(in srgb, var(--color-brand-600) 82%, transparent);
  }

  :global(.dark)
    .abc-score
    :global(.abc-score-slide-music :where(path, line, polyline, polygon)) {
    fill: color-mix(in srgb, var(--color-brand-300) 88%, transparent);
    stroke: color-mix(in srgb, var(--color-brand-300) 88%, transparent);
  }

  .abc-score :global(text[data-name="unalignedWords"]) {
    transform: translateX(0.375rem);
  }

  .abc-score :global(.abc-score-system svg) {
    display: block;
    max-width: 100%;
    height: auto;
    color: inherit;
  }
</style>
