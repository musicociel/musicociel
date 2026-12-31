<script lang="ts">
  import { onMount } from "svelte";
  import {
    balancedChunks,
    sectionLines,
    sectionRawContent,
    sections,
    transposeGridLine,
  } from "@musicociel/chordpro";
  import type { ChordProSong } from "@musicociel/chordpro";
  import {
    abcTransposition,
    extractAbcLeadsheet,
    extractAbcLyrics,
    type AbcScoreSystemRange,
  } from "./abc.js";
  import AbcBlock from "./AbcBlock.svelte";
  import AbcScore from "./AbcScore.svelte";
  import {
    SCORE_ZOOM_DEFAULT,
    computeChordLineSpacing,
    layoutChordWords,
    projectorCommentText,
    sectionsAreScoreOnly,
    segmentLyricText,
    transposeForKeyAndCapo,
    type Notation,
    type PlaybackLyricToken,
    type LayoutSegment,
  } from "./song-layout.js";
  import { continuedSectionDetails, sectionLabel } from "./section-label.js";
  import PagedView from "./PagedView.svelte";
  import {
    songSlideSections,
    type SlideSongSection,
  } from "../../core/abc-slides.js";
  import { abcTuneStartOffsets } from "../../core/abc-tunes.js";
  import {
    abcScoreSectionPageMapping,
    abcScoreSectionsAtPosition,
    abcScoreSlideAnchors,
    abcScoreSystemOverlapsMusicPosition,
    type AbcScoreMusicPosition,
    type AbcScoreSlideAnchor,
  } from "../../core/abc-score-sync.js";
  import * as m from "./paraglide/messages.js";

  interface Props {
    song: ChordProSong;
    showChords?: boolean;
    showScore?: boolean;
    semitones?: number;
    capo?: number;
    sourceKey?: string;
    targetKey?: string;
    displayNotation?: Notation;
    fontSize?: number;
    scoreZoom?: number;
    maxLines?: number;
    onlySection?: number;
    activeSection?: number;
    onSelectSection?: (section: number) => void;
    scorePositions?: AbcScoreMusicPosition[];
    followScorePosition?: boolean;
    onSelectScorePosition?: (position: AbcScoreMusicPosition) => void;
    followActiveSection?: boolean;
    autoFit?: boolean;
    showCommentSections?: boolean;
    paged?: boolean;
    page?: number;
    onPageCount?: (pageCount: number) => void;
    onPageChange?: (page: number, detail: { byUser: boolean }) => void;
    onVerticalSwipe?: (direction: -1 | 1) => void;
    showPager?: boolean;
    itemPages?: number[];
    sectionPages?: number[][];
  }

  let {
    song,
    showChords = true,
    showScore = false,
    semitones = 0,
    capo = 0,
    sourceKey,
    targetKey,
    displayNotation,
    fontSize = 24,
    scoreZoom = SCORE_ZOOM_DEFAULT,
    maxLines,
    onlySection,
    activeSection,
    onSelectSection,
    scorePositions = [],
    followScorePosition = false,
    onSelectScorePosition,
    followActiveSection = false,
    autoFit = false,
    showCommentSections = false,
    paged = false,
    page = $bindable(0),
    onPageCount,
    onPageChange,
    onVerticalSwipe,
    showPager = true,
    itemPages = $bindable([]),
    sectionPages = $bindable([]),
  }: Props = $props();
  const MIN_READABLE_SCALE = 0.8;
  const CHORD_GAP_EM = 0.45;
  let root: HTMLElement | undefined = $state();
  let fitFrame = 0;
  let fragmentPages = $state<number[]>([]);
  let renderedScoreSystems = $state<AbcScoreSystemRange[]>([]);
  let scoreSlideAnchors = $state<AbcScoreSlideAnchor[]>([]);
  let sectionPartCounts = $state<number[]>([]);
  let previousFragmentationSettings: unknown[] | undefined;
  let pointerOrigin:
    | { x: number; y: number; time: number; section: number; touch: boolean }
    | undefined;
  let pointerDragged = false;
  let touchTapSelectedAt = Number.NEGATIVE_INFINITY;
  const songSections = $derived(
    maxLines === undefined
      ? sections(song)
      : songSlideSections(song, { maxLines }),
  );
  const visibleSections = $derived(
    onlySection === undefined
      ? songSections
      : songSections.filter((section) => section.index === onlySection),
  );
  const scoreOnly = $derived(sectionsAreScoreOnly(visibleSections));
  const visibleSectionLayouts = $derived.by(() => {
    let nextAbcTuneIndexOffset = 0;
    return visibleSections.map((section) => {
      const isAbc = section.type === "abc";
      const tuneIndexOffset = nextAbcTuneIndexOffset;
      const abcSource = isAbc ? sectionRawContent(song, section) : undefined;
      if (abcSource) {
        nextAbcTuneIndexOffset += Math.max(
          1,
          abcTuneStartOffsets(abcSource).length,
        );
      }
      const abcLyrics = abcSource ? extractAbcLyrics(abcSource) : [];
      const slideSection = section as SlideSongSection;
      const abcLeadsheet = abcSource
        ? extractAbcLeadsheet(abcSource, {
            includeAnchors: true,
            includePlaybackTokens: true,
          })
        : undefined;
      const visibleAbcLeadsheet =
        abcLeadsheet && slideSection.abcLineStart !== undefined
          ? abcLeadsheet.slice(
              slideSection.abcLineStart,
              (slideSection.abcLineEnd ?? slideSection.abcLineStart) + 1,
            )
          : abcLeadsheet;
      const sourceLines =
        isAbc && scoreOnly
          ? (visibleAbcLeadsheet ?? []).map((line) => {
              if (line.empty)
                return { type: "empty" as const, raw: "", ending: "\n" };
              const segments = line.segments.map((segment) => ({
                ...segment,
                ...(segment.playbackTokens
                  ? {
                      playbackTokens: segment.playbackTokens.map((token) => ({
                        ...token,
                        tuneIndex: token.tuneIndex + tuneIndexOffset,
                      })),
                    }
                  : {}),
              }));
              return {
                type: "lyrics" as const,
                raw: segments
                  .map(
                    (segment) =>
                      `${segment.chord ? `[${segment.chord}]` : ""}${segment.lyrics}`,
                  )
                  .join(""),
                ending: "\n",
                segments,
                ...(line.anchor ? { anchor: line.anchor } : {}),
                ...(line.voice ? { voice: line.voice } : {}),
              };
            })
          : sectionLines(song, section);
      const layoutLine = (
        line: (typeof sourceLines)[number],
        lineIndex: number,
      ) => {
        const chordWords =
          line.type === "lyrics" && section.type !== "grid"
            ? layoutChordWords(line)
            : [];
        return {
          line,
          lineIndex,
          chordWords,
          lineHasLyrics: chordWords.some(
            (item) =>
              item.type === "word" &&
              item.segments.some((segment) => Boolean(segment.lyrics.trim())),
          ),
          lineHasChords: chordWords.some(
            (item) =>
              item.type === "word" &&
              item.segments.some((segment) => segment.chord),
          ),
        };
      };
      return {
        section,
        isAbc,
        abcSource,
        abcLyrics,
        tuneIndexOffset,
        lines: sourceLines.map(layoutLine),
      };
    });
  });
  const scoreParts = $derived.by(() => {
    // Virtual ABC slides share one source section; render its notation once.
    const parts: Array<{
      key: string;
      source: string;
      lineOffset: number;
      lineCount: number;
      sections: SlideSongSection[];
    }> = [];
    const partIndexes: Record<string, number> = {};
    let nextLineOffset = 0;
    for (const layout of visibleSectionLayouts) {
      const source = layout.abcSource?.trim();
      if (!source) continue;
      const sectionKey = `${layout.section.startLine}:${layout.section.endLine}`;
      let partIndex = partIndexes[sectionKey];
      if (partIndex === undefined) {
        const lineCount = extractAbcLeadsheet(source).length;
        partIndex = parts.length;
        partIndexes[sectionKey] = partIndex;
        parts.push({
          key: sectionKey,
          source,
          lineOffset: nextLineOffset,
          lineCount,
          sections: [],
        });
        nextLineOffset += lineCount;
      }
      parts[partIndex]!.sections.push(layout.section as SlideSongSection);
    }
    return parts;
  });
  const scoreSource = $derived(
    scoreParts.map((part) => part.source).join("\n\n"),
  );
  const scoreSlideRanges = $derived(
    scoreParts.flatMap((part) =>
      part.sections.map((section) => ({
        section: section.index,
        lineStart: part.lineOffset + (section.abcLineStart ?? 0),
        lineEnd:
          part.lineOffset +
          (section.abcLineEnd ?? Math.max(0, part.lineCount - 1)),
      })),
    ),
  );
  const playbackScoreAnchors = $derived(
    abcScoreSlideAnchors(scoreSource, scoreSlideRanges),
  );
  const playbackSection = $derived.by(() => {
    for (const position of scorePositions) {
      const section = abcScoreSectionsAtPosition(
        playbackScoreAnchors,
        position,
      )[0];
      if (section !== undefined) return section;
    }
    return undefined;
  });
  const scoreMode = $derived(showScore && scoreOnly && Boolean(scoreSource));
  type RenderedSectionLayout = (typeof visibleSectionLayouts)[number];
  type RenderedLineLayout = RenderedSectionLayout["lines"][number];
  interface SectionFragmentLayout {
    key: string;
    sectionLayout: RenderedSectionLayout;
    lines: RenderedLineLayout[];
    partIndex: number;
    partCount: number;
  }
  const visibleSectionFragments = $derived.by(() => {
    const fragments: SectionFragmentLayout[] = [];
    for (const sectionLayout of visibleSectionLayouts) {
      if (sectionLayout.isAbc && !scoreOnly) {
        if (
          !showChords &&
          sectionLayout.abcLyrics.length === 0 &&
          !sectionLabel(sectionLayout.section, songSections) &&
          onlySection === undefined
        ) {
          continue;
        }
        fragments.push({
          key: `${sectionLayout.section.index}-0`,
          sectionLayout,
          lines: [],
          partIndex: 0,
          partCount: 1,
        });
        continue;
      }
      const lineCount = sectionLayout.lines.length;
      const requestedCount =
        sectionPartCounts[sectionLayout.section.index] ?? 1;
      const partCount = Math.min(lineCount || 1, Math.max(1, requestedCount));
      const chunkSizes = lineCount ? balancedChunks(lineCount, partCount) : [0];
      let lineOffset = 0;
      for (const [partIndex, chunkSize] of chunkSizes.entries()) {
        fragments.push({
          key: `${sectionLayout.section.index}-${partIndex}`,
          sectionLayout,
          lines: sectionLayout.lines.slice(lineOffset, lineOffset + chunkSize),
          partIndex,
          partCount: chunkSizes.length,
        });
        lineOffset += chunkSize;
      }
    }
    return fragments;
  });
  const sectionPageMapping = $derived.by(() => {
    const pages: number[][] = [];
    const firstPages: number[] = [];
    for (const [fragmentIndex, fragment] of visibleSectionFragments.entries()) {
      const pageNumber = fragmentPages[fragmentIndex];
      if (pageNumber === undefined) continue;
      const sectionIndex = fragment.sectionLayout.section.index;
      const pagesForSection = (pages[sectionIndex] ??= []);
      if (!pagesForSection.includes(pageNumber))
        pagesForSection.push(pageNumber);
      if (firstPages[sectionIndex] === undefined)
        firstPages[sectionIndex] = pageNumber;
    }
    return { firstPages, pages };
  });
  const scoreSectionPageMapping = $derived(
    abcScoreSectionPageMapping(
      scoreSlideAnchors,
      renderedScoreSystems,
      fragmentPages,
    ),
  );
  $effect(() => {
    if (scoreMode) {
      itemPages = scoreSectionPageMapping.firstPages;
      sectionPages = scoreSectionPageMapping.pages;
      return;
    }
    itemPages = sectionPageMapping.firstPages;
    sectionPages = sectionPageMapping.pages;
  });

  $effect(() => {
    if (!followScorePosition || scorePositions.length === 0) return;
    if (scoreMode) {
      const systemIndex = renderedScoreSystems.findIndex((system) =>
        scorePositions.some((position) =>
          abcScoreSystemOverlapsMusicPosition(system, position),
        ),
      );
      if (systemIndex < 0) return;
      const targetPage = fragmentPages[systemIndex];
      if (targetPage !== undefined && page !== targetPage) page = targetPage;
      return;
    }
    const fragmentIndex = playbackFragmentIndex();
    const targetPage =
      fragmentIndex !== undefined
        ? fragmentPages[fragmentIndex]
        : playbackSection !== undefined
          ? sectionPageMapping.firstPages[playbackSection]
          : undefined;
    if (targetPage !== undefined && page !== targetPage) page = targetPage;
  });

  $effect(() => {
    if (!scoreMode || !followActiveSection || activeSection === undefined)
      return;
    const livePages = scoreSectionPageMapping.pages[activeSection] ?? [];
    const firstLivePage = scoreSectionPageMapping.firstPages[activeSection];
    if (
      firstLivePage !== undefined &&
      !livePages.includes(page) &&
      page !== firstLivePage
    )
      page = firstLivePage;
  });

  function handleItemScales(scales: number[]) {
    if (!paged) return;
    const nextPartCounts = [...sectionPartCounts];
    let changed = false;
    for (
      let fragmentIndex = 0;
      fragmentIndex < Math.min(scales.length, visibleSectionFragments.length);
      fragmentIndex += 1
    ) {
      if (scales[fragmentIndex]! >= MIN_READABLE_SCALE) continue;
      const fragment = visibleSectionFragments[fragmentIndex]!;
      if (fragment.sectionLayout.isAbc && fragment.lines.length === 0) continue;
      const sectionIndex = fragment.sectionLayout.section.index;
      const lineCount = fragment.sectionLayout.lines.length;
      const currentCount = Math.min(
        lineCount,
        Math.max(1, sectionPartCounts[sectionIndex] ?? 1),
      );
      if (currentCount >= lineCount) continue;
      nextPartCounts[sectionIndex] = currentCount + 1;
      changed = true;
    }
    if (changed) sectionPartCounts = nextPartCounts;
  }

  function lyricPlaybackText(
    segment: LayoutSegment,
    lineLayout: RenderedLineLayout,
    itemIndex: number,
    mode: "layout" | "nonblank" | "plain",
  ): string {
    if (mode === "layout")
      return segmentLyricText(segment, lineLayout.chordWords, itemIndex);
    if (mode === "nonblank") return segment.lyrics || "\u00a0";
    return segment.lyrics;
  }

  function playbackLyricPieces(
    segment: LayoutSegment,
    text: string,
  ): PlaybackLyricToken[] | undefined {
    const pieces = segment.playbackTokens;
    return pieces?.length && pieces.map((piece) => piece.text).join("") === text
      ? pieces
      : undefined;
  }

  function playbackLyricTokenActive(token: PlaybackLyricToken): boolean {
    return scorePositions.some(
      (position) =>
        position.tuneIndex === token.tuneIndex &&
        position.startChar < token.endChar &&
        position.endChar > token.startChar,
    );
  }

  function anchorOverlapsPlaybackPositions(
    anchor: unknown,
    abcSource: string | undefined,
    tuneIndexOffset: number,
  ): boolean {
    if (!anchor || typeof anchor !== "object" || !abcSource) return false;
    const music = anchor as {
      kind?: string;
      tuneIndex?: number;
      startChar?: number;
      endChar?: number;
    };
    if (
      music.kind !== "music" ||
      typeof music.tuneIndex !== "number" ||
      typeof music.startChar !== "number" ||
      typeof music.endChar !== "number"
    )
      return false;
    const tuneIndex = music.tuneIndex;
    const offset = abcTuneStartOffsets(abcSource)[tuneIndex] ?? 0;
    const startChar = music.startChar - offset;
    const endChar = music.endChar - offset;
    return scorePositions.some(
      (position) =>
        position.tuneIndex === tuneIndex + tuneIndexOffset &&
        position.startChar < endChar &&
        position.endChar > startChar,
    );
  }

  function playbackFragmentIndex(): number | undefined {
    for (const [fragmentIndex, fragment] of visibleSectionFragments.entries()) {
      if (!fragment.sectionLayout.isAbc) continue;
      for (const line of fragment.lines) {
        const anchor = (line.line as { anchor?: unknown }).anchor;
        if (
          anchorOverlapsPlaybackPositions(
            anchor,
            fragment.sectionLayout.abcSource,
            fragment.sectionLayout.tuneIndexOffset,
          )
        )
          return fragmentIndex;
      }
    }
    return undefined;
  }

  function accessibleSectionTitle(section: Parameters<typeof sectionLabel>[0]) {
    const title = sectionLabel(section, songSections);
    if (title) return title;
    const continuation = continuedSectionDetails(section, songSections);
    const sectionPosition = songSections.findIndex(
      (candidate) => candidate.index === section.index,
    );
    return continuation
      ? m.sectionContinued({
          title: continuation.title,
          part: continuation.part,
        })
      : `${m.section()} ${sectionPosition >= 0 ? sectionPosition + 1 : section.index + 1}`;
  }

  function fitText() {
    if (!root) return;
    if (!autoFit) {
      root.classList.remove("projector-overflow");
      return;
    }
    const section = root.querySelector<HTMLElement>(".song-section");
    if (!section) {
      root.classList.remove("projector-overflow");
      return;
    }
    const style = window.getComputedStyle(root);
    const availableWidth =
      root.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight);
    const availableHeight =
      root.clientHeight -
      parseFloat(style.paddingTop) -
      parseFloat(style.paddingBottom);
    if (availableWidth <= 0 || availableHeight <= 0) return;

    let low = 8;
    let high = Math.min(900, availableHeight);
    let best = low;
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const size = (low + high) / 2;
      root.style.setProperty("--song-size", `${size}px`);
      if (
        section.scrollHeight <= availableHeight * 0.88 &&
        section.scrollWidth <= availableWidth + 1
      ) {
        best = size;
        low = size;
      } else {
        high = size;
      }
    }
    root.style.setProperty("--song-size", `${best}px`);
    root.classList.toggle(
      "projector-overflow",
      section.scrollHeight > availableHeight + 1 ||
        section.scrollWidth > availableWidth + 1,
    );
  }

  function adjustChordSpacing() {
    if (!root) return;
    const MAX_PASSES = 4;
    const lines = root.querySelectorAll<HTMLElement>(
      ".song-line:not(.chords-only)",
    );
    for (const line of lines) {
      line.style.paddingInlineEnd = "";
      const segments = line.querySelectorAll<HTMLElement>(".chord-segment");
      for (const segment of segments) segment.style.paddingInlineEnd = "";
      if (!showChords) continue;

      const symbols = Array.from(
        line.querySelectorAll<HTMLElement>(
          ".chord-symbol:not(.chord-placeholder)",
        ),
      );
      if (symbols.length === 0) continue;

      const section = line.closest<HTMLElement>(".song-section");
      const scale =
        section && section.offsetWidth > 0
          ? section.getBoundingClientRect().width / section.offsetWidth
          : 1;
      const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
      const chordFontSize =
        Number.parseFloat(window.getComputedStyle(symbols[0]!).fontSize) || 0;
      const gap = chordFontSize * CHORD_GAP_EM;
      const symbolSegments = symbols.map((symbol) =>
        symbol.closest<HTMLElement>(".chord-segment"),
      );
      const words = line.querySelectorAll<HTMLElement>(".song-word");
      const lastWord = words[words.length - 1];
      const appliedPaddings = symbols.map(() => 0);

      let appliedLinePaddingEnd = 0;
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        const measurements = symbols.map((symbol) => {
          const rect = symbol.getBoundingClientRect();
          return {
            left: rect.left / safeScale,
            top: rect.top / safeScale,
            width: rect.width / safeScale,
          };
        });

        const lastSegment = symbolSegments[symbolSegments.length - 1];
        const lastWordRect = lastWord?.getBoundingClientRect();
        const lastSegmentRect = lastSegment?.getBoundingClientRect();
        const lineContentRight =
          lastWordRect &&
          lastSegmentRect &&
          Math.abs(lastWordRect.top - lastSegmentRect.top) / safeScale <= 2
            ? lastWordRect.right / safeScale
            : undefined;
        const { segmentPaddings, linePaddingEnd } = computeChordLineSpacing(
          measurements,
          gap,
          lineContentRight,
        );

        let changed = false;
        for (let index = 0; index < symbols.length; index += 1) {
          const extra = segmentPaddings[index] ?? 0;
          if (extra <= 0) continue;
          const segment = symbolSegments[index];
          if (!segment) continue;
          appliedPaddings[index] = (appliedPaddings[index] ?? 0) + extra;
          segment.style.paddingInlineEnd = `${appliedPaddings[index]}px`;
          changed = true;
        }
        if (linePaddingEnd > appliedLinePaddingEnd + 0.5) {
          appliedLinePaddingEnd = linePaddingEnd;
          line.style.paddingInlineEnd = `${appliedLinePaddingEnd}px`;
          changed = true;
        }
        if (!changed) break;
      }
    }
  }

  function scheduleFit() {
    window.cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(() => {
      fitFrame = 0;
      fitText();
      adjustChordSpacing();
    });
  }

  function transposeGrid(raw: string) {
    return transposeGridLine(raw, (chord) =>
      transposeForKeyAndCapo(
        chord,
        sourceKey,
        targetKey,
        semitones,
        capo,
        displayNotation,
      ),
    );
  }

  function isInteractiveTarget(target: unknown) {
    return (
      target instanceof Element &&
      target.closest("a,button,input,select,textarea") !== null
    );
  }

  function handlePointerDown(event: PointerEvent, sectionIndex: number) {
    pointerOrigin = {
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
      section: sectionIndex,
      touch: event.pointerType === "touch" || event.pointerType === "pen",
    };
    pointerDragged = false;
  }

  function handlePointerMove(event: MouseEvent) {
    if (!pointerOrigin) return;
    if (
      Math.hypot(
        event.clientX - pointerOrigin.x,
        event.clientY - pointerOrigin.y,
      ) > 8
    )
      pointerDragged = true;
  }

  function handlePointerUp(event: PointerEvent) {
    handlePointerMove(event);
    const origin = pointerOrigin;
    pointerOrigin = undefined;
    // Chromium drops the click of a tap that stops a swipe fling, so touch taps select on pointerup.
    if (
      !origin?.touch ||
      pointerDragged ||
      event.timeStamp - origin.time > 500 ||
      isInteractiveTarget(event.target)
    )
      return;
    touchTapSelectedAt = event.timeStamp;
    onSelectSection?.(origin.section);
  }

  function handleSectionClick(event: MouseEvent, sectionIndex: number) {
    if (event.detail > 0 && event.timeStamp - touchTapSelectedAt < 1000) {
      touchTapSelectedAt = Number.NEGATIVE_INFINITY;
      return;
    }
    const selection = window.getSelection()?.toString();
    if (selection || pointerDragged) {
      pointerDragged = false;
      return;
    }
    if (isInteractiveTarget(event.target)) return;
    onSelectSection?.(sectionIndex);
  }

  function handleSectionKeydown(event: KeyboardEvent, sectionIndex: number) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelectSection?.(sectionIndex);
  }

  $effect(() => {
    const settings = [
      song,
      maxLines,
      fontSize,
      showChords,
      showScore,
      semitones,
      capo,
      sourceKey,
      targetKey,
      displayNotation,
      onlySection,
      autoFit,
      showCommentSections,
      paged,
    ];
    if (
      previousFragmentationSettings &&
      settings.some(
        (setting, index) =>
          !Object.is(setting, previousFragmentationSettings![index]),
      )
    )
      sectionPartCounts = [];
    previousFragmentationSettings = settings;
  });

  onMount(() => {
    if (!root) return;
    let previousWidth = root.clientWidth;
    let previousHeight = root.clientHeight;
    const resetFragments = () => {
      if (root) {
        previousWidth = root.clientWidth;
        previousHeight = root.clientHeight;
      }
      sectionPartCounts = [];
      scheduleFit();
    };
    const observer = new window.ResizeObserver(() => {
      if (!root) return;
      if (
        root.clientWidth !== previousWidth ||
        root.clientHeight !== previousHeight
      ) {
        previousWidth = root.clientWidth;
        previousHeight = root.clientHeight;
        resetFragments();
      }
      scheduleFit();
    });
    observer.observe(root);
    window.addEventListener("resize", resetFragments);
    scheduleFit();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resetFragments);
      window.cancelAnimationFrame(fitFrame);
    };
  });

  $effect(() => {
    void visibleSectionFragments;
    void showChords;
    void showScore;
    void semitones;
    void capo;
    void sourceKey;
    void targetKey;
    void displayNotation;
    void fontSize;
    adjustChordSpacing();
  });

  $effect(() => {
    if (autoFit) {
      void visibleSections;
      scheduleFit();
    }
  });
</script>

{#snippet lyricPlaybackContent(
  segment: LayoutSegment,
  lineLayout: RenderedLineLayout,
  itemIndex: number,
  mode: "layout" | "nonblank" | "plain",
)}
  {#if playbackLyricPieces(segment, lyricPlaybackText(segment, lineLayout, itemIndex, mode))}
    {#each playbackLyricPieces(segment, lyricPlaybackText(segment, lineLayout, itemIndex, mode)) ?? [] as piece, pieceIndex (`${itemIndex}-${pieceIndex}-${piece.startChar}`)}
      <span
        class={{
          "playback-lyric-active": playbackLyricTokenActive(piece),
        }}
        data-playing-lyric={playbackLyricTokenActive(piece)
          ? "true"
          : undefined}
      >
        {piece.text}
      </span>
    {/each}
  {:else}
    {lyricPlaybackText(segment, lineLayout, itemIndex, mode)}
  {/if}
{/snippet}

{#snippet sectionItems()}
  {#each visibleSectionFragments as fragmentLayout (fragmentLayout.key)}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <section
      data-page-item
      data-section-index={fragmentLayout.sectionLayout.section.index}
      data-section-fragment={fragmentLayout.partIndex}
      data-section-fragment-count={fragmentLayout.partCount}
      class={{
        "song-section": true,
        active: activeSection === fragmentLayout.sectionLayout.section.index,
        selectable: Boolean(onSelectSection),
      }}
      id={fragmentLayout.partIndex === 0
        ? `section-${fragmentLayout.sectionLayout.section.index}`
        : `section-${fragmentLayout.sectionLayout.section.index}-fragment-${fragmentLayout.partIndex}`}
      role={onSelectSection ? "button" : undefined}
      tabindex={onSelectSection ? 0 : undefined}
      aria-current={activeSection === fragmentLayout.sectionLayout.section.index
        ? "true"
        : undefined}
      aria-label={onSelectSection
        ? m.selectSection({
            title: accessibleSectionTitle(fragmentLayout.sectionLayout.section),
          })
        : undefined}
      onclick={(event) =>
        handleSectionClick(event, fragmentLayout.sectionLayout.section.index)}
      onkeydown={(event) =>
        handleSectionKeydown(event, fragmentLayout.sectionLayout.section.index)}
      onpointerdown={(event) =>
        handlePointerDown(event, fragmentLayout.sectionLayout.section.index)}
      onpointermove={handlePointerMove}
      onpointerup={handlePointerUp}
      onpointercancel={() => {
        pointerOrigin = undefined;
        pointerDragged = false;
      }}
    >
      {#if fragmentLayout.partIndex === 0}
        {#if fragmentLayout.sectionLayout.isAbc}
          {#if !showChords && fragmentLayout.sectionLayout.abcLyrics.length === 0 && showCommentSections && sectionLabel(fragmentLayout.sectionLayout.section, songSections)}
            <p class="projector-comment">
              {sectionLabel(fragmentLayout.sectionLayout.section, songSections)}
            </p>
          {:else if sectionLabel(fragmentLayout.sectionLayout.section, songSections)}
            <h2>
              {sectionLabel(fragmentLayout.sectionLayout.section, songSections)}
            </h2>
          {/if}
        {:else if showCommentSections && projectorCommentText(song, fragmentLayout.sectionLayout.section)}
          <p class="projector-comment">
            {projectorCommentText(song, fragmentLayout.sectionLayout.section)}
          </p>
        {:else}
          {#if sectionLabel(fragmentLayout.sectionLayout.section, songSections)}
            <h2>
              {sectionLabel(fragmentLayout.sectionLayout.section, songSections)}
            </h2>
          {/if}
        {/if}
      {/if}
      {#if fragmentLayout.sectionLayout.isAbc}
        {#if showChords && !scoreOnly}
          <AbcBlock
            source={fragmentLayout.sectionLayout.abcSource ?? ""}
            transposition={abcTransposition(
              sourceKey,
              targetKey,
              semitones,
              capo,
            )}
            {displayNotation}
            {scoreZoom}
          />
        {:else if fragmentLayout.lines.length === 0}
          {#each fragmentLayout.sectionLayout.abcLyrics as lyric, lyricIndex (`${fragmentLayout.sectionLayout.section.index}-abc-lyric-${lyricIndex}`)}
            <div class="song-line">
              <span class="lyric-segment">{lyric}</span>
            </div>
          {/each}
        {/if}
      {/if}
      {#each fragmentLayout.lines as lineLayout (`${fragmentLayout.sectionLayout.section.index}-${lineLayout.lineIndex}`)}
        {#if lineLayout.line.type === "lyrics"}
          {#if fragmentLayout.sectionLayout.section.type === "grid"}
            {#if showChords}
              <div class="song-grid whitespace-pre font-mono">
                {transposeGrid(lineLayout.line.raw)}
              </div>
            {/if}
          {:else if showChords && lineLayout.lineHasChords && !lineLayout.lineHasLyrics}
            <div class="song-line chords-only">
              {#each lineLayout.chordWords as item, itemIndex (`${lineLayout.lineIndex}-${itemIndex}`)}
                {#if item.type === "word"}
                  {#each item.segments as segment, segmentIndex (`${itemIndex}-${segmentIndex}`)}
                    {#if segment.chord}
                      <span class="chord-symbol">
                        {transposeForKeyAndCapo(
                          segment.chord,
                          sourceKey,
                          targetKey,
                          semitones,
                          capo,
                          displayNotation,
                        )}
                      </span>
                    {/if}
                  {/each}
                {/if}
              {/each}
            </div>
          {:else if lineLayout.lineHasLyrics || showChords}
            <div class="song-line">
              {#each lineLayout.chordWords as item, itemIndex (`${lineLayout.lineIndex}-${itemIndex}`)}
                {#if item.type === "space"}
                  <span class="song-space">{item.text}</span>
                {:else}
                  <span class="song-word" data-lyrics={item.lyrics}>
                    {#each item.segments as segment, segmentIndex (`${itemIndex}-${segmentIndex}`)}
                      {#if showChords && segment.chord}
                        <span class="chord-segment">
                          <span class="chord-symbol">
                            {transposeForKeyAndCapo(
                              segment.chord,
                              sourceKey,
                              targetKey,
                              semitones,
                              capo,
                              displayNotation,
                            )}
                          </span>
                          <span class="lyric-segment">
                            {@render lyricPlaybackContent(
                              segment,
                              lineLayout,
                              itemIndex,
                              "layout",
                            )}
                          </span>
                        </span>
                      {:else if showChords && lineLayout.lineHasChords}
                        <span class="chord-segment">
                          <span
                            class="chord-symbol chord-placeholder"
                            aria-hidden="true"
                          >
                            &nbsp;
                          </span>
                          <span class="lyric-segment">
                            {@render lyricPlaybackContent(
                              segment,
                              lineLayout,
                              itemIndex,
                              "nonblank",
                            )}
                          </span>
                        </span>
                      {:else}
                        <span class="lyric-segment">
                          {@render lyricPlaybackContent(
                            segment,
                            lineLayout,
                            itemIndex,
                            "plain",
                          )}
                        </span>
                      {/if}
                    {/each}
                  </span>
                {/if}
              {/each}
            </div>
          {/if}
        {:else if lineLayout.line.type === "empty"}
          <div class="song-line" aria-hidden="true">&nbsp;</div>
        {/if}
      {/each}
    </section>
  {/each}
{/snippet}

{#snippet scoreItems()}
  <AbcScore
    source={scoreSource}
    transposition={abcTransposition(sourceKey, targetKey, semitones, capo)}
    {displayNotation}
    {scoreZoom}
    paginateSystems={paged}
    slideRanges={scoreSlideRanges}
    {activeSection}
    {onSelectSection}
    playbackPositions={scorePositions}
    onSelectPlaybackPosition={onSelectScorePosition}
    onSlideAnchorsChange={(anchors) => (scoreSlideAnchors = anchors)}
    onSystemsChange={(systems) => (renderedScoreSystems = systems)}
  />
{/snippet}

{#if scoreMode}
  {#if paged}
    <article
      bind:this={root}
      class="reader paged-reader"
      style={`--song-size: ${fontSize}px`}
    >
      <PagedView
        bind:page
        bind:itemPages={fragmentPages}
        {onPageCount}
        {onPageChange}
        {onVerticalSwipe}
        {showPager}
      >
        {@render scoreItems()}
      </PagedView>
    </article>
  {:else}
    <article
      bind:this={root}
      class="reader"
      style={`--song-size: ${fontSize}px`}
    >
      {@render scoreItems()}
    </article>
  {/if}
{:else if paged}
  <article
    bind:this={root}
    class="reader paged-reader"
    style={`--song-size: ${fontSize}px`}
  >
    <PagedView
      bind:page
      bind:itemPages={fragmentPages}
      {onPageCount}
      {onPageChange}
      {onVerticalSwipe}
      {showPager}
      onItemScales={handleItemScales}
    >
      {@render sectionItems()}
    </PagedView>
  </article>
{:else}
  <article bind:this={root} class="reader" style={`--song-size: ${fontSize}px`}>
    {@render sectionItems()}
  </article>
{/if}
