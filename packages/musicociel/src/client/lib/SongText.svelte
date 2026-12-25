<script lang="ts">
  import { onMount } from "svelte";
  import {
    sectionLines,
    sections,
    transposeGridLine,
  } from "@musicociel/chordpro";
  import type { ChordProSong } from "@musicociel/chordpro";
  import {
    layoutChordWords,
    projectorCommentText,
    transposeForKeyAndCapo,
    type Notation,
  } from "./song-layout.js";
  import { continuedSectionDetails, sectionLabel } from "./section-label.js";
  import PagedView from "./PagedView.svelte";
  import * as m from "./paraglide/messages.js";

  interface Props {
    song: ChordProSong;
    showChords?: boolean;
    semitones?: number;
    capo?: number;
    sourceKey?: string;
    targetKey?: string;
    displayNotation?: Notation;
    fontSize?: number;
    onlySection?: number;
    activeSection?: number;
    onSelectSection?: (section: number) => void;
    autoFit?: boolean;
    showCommentSections?: boolean;
    paged?: boolean;
    page?: number;
    onPageCount?: (pageCount: number) => void;
    onPageChange?: (page: number, detail: { byUser: boolean }) => void;
    itemPages?: number[];
  }

  let {
    song,
    showChords = true,
    semitones = 0,
    capo = 0,
    sourceKey,
    targetKey,
    displayNotation,
    fontSize = 24,
    onlySection,
    activeSection,
    onSelectSection,
    autoFit = false,
    showCommentSections = false,
    paged = false,
    page = $bindable(0),
    onPageCount,
    onPageChange,
    itemPages = $bindable([]),
  }: Props = $props();
  let root: HTMLElement | undefined = $state();
  let fitFrame = 0;
  let pointerOrigin: { x: number; y: number } | undefined;
  let pointerDragged = false;
  const songSections = $derived(sections(song));
  const visibleSections = $derived(
    onlySection === undefined
      ? songSections
      : songSections.filter((section) => section.index === onlySection),
  );
  const visibleSectionLayouts = $derived(
    visibleSections.map((section) => ({
      section,
      lines: sectionLines(song, section).map((line, lineIndex) => {
        const chordWords =
          line.type === "lyrics" && section.type !== "grid"
            ? layoutChordWords(line)
            : [];
        return {
          line,
          lineIndex,
          chordWords,
          lineHasChords: chordWords.some(
            (item) =>
              item.type === "word" &&
              item.segments.some((segment) => segment.chord),
          ),
        };
      }),
    })),
  );

  function accessibleSectionTitle(section: Parameters<typeof sectionLabel>[0]) {
    const title = sectionLabel(section, songSections);
    if (title) return title;
    const continuation = continuedSectionDetails(section, songSections);
    return continuation
      ? m.sectionContinued({
          title: continuation.title,
          part: continuation.part,
        })
      : title;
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

  function scheduleFit() {
    window.cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(() => {
      fitFrame = 0;
      fitText();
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

  function handlePointerDown(event: MouseEvent) {
    pointerOrigin = { x: event.clientX, y: event.clientY };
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

  function handlePointerUp(event: MouseEvent) {
    handlePointerMove(event);
    pointerOrigin = undefined;
  }

  function handleSectionClick(event: MouseEvent, sectionIndex: number) {
    const selection = window.getSelection()?.toString();
    if (selection || pointerDragged) {
      pointerDragged = false;
      return;
    }
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("a,button,input,select,textarea")
    )
      return;
    onSelectSection?.(sectionIndex);
  }

  function handleSectionKeydown(event: KeyboardEvent, sectionIndex: number) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelectSection?.(sectionIndex);
  }

  onMount(() => {
    if (!autoFit || !root) return;
    const observer = new window.ResizeObserver(scheduleFit);
    observer.observe(root);
    window.addEventListener("resize", scheduleFit);
    scheduleFit();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", scheduleFit);
      window.cancelAnimationFrame(fitFrame);
    };
  });

  $effect(() => {
    if (autoFit) {
      void visibleSections;
      scheduleFit();
    }
  });
</script>

{#snippet sectionItems()}
  {#each visibleSectionLayouts as sectionLayout (sectionLayout.section.index)}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <section
      data-page-item
      class={{
        "song-section": true,
        active: activeSection === sectionLayout.section.index,
        selectable: Boolean(onSelectSection),
      }}
      id={`section-${sectionLayout.section.index}`}
      role={onSelectSection ? "button" : undefined}
      tabindex={onSelectSection ? 0 : undefined}
      aria-current={activeSection === sectionLayout.section.index
        ? "true"
        : undefined}
      aria-label={onSelectSection
        ? m.selectSection({
            title: accessibleSectionTitle(sectionLayout.section),
          })
        : undefined}
      onclick={(event) =>
        handleSectionClick(event, sectionLayout.section.index)}
      onkeydown={(event) =>
        handleSectionKeydown(event, sectionLayout.section.index)}
      onpointerdown={handlePointerDown}
      onpointermove={handlePointerMove}
      onpointerup={handlePointerUp}
      onpointercancel={() => {
        pointerOrigin = undefined;
        pointerDragged = false;
      }}
    >
      {#if showCommentSections && projectorCommentText(song, sectionLayout.section)}
        <p class="projector-comment">
          {projectorCommentText(song, sectionLayout.section)}
        </p>
      {:else}
        {#if sectionLayout.section.label || !sectionLayout.section.continued}
          <h2>{sectionLabel(sectionLayout.section, songSections)}</h2>
        {/if}
      {/if}
      {#each sectionLayout.lines as lineLayout (`${sectionLayout.section.index}-${lineLayout.lineIndex}`)}
        {#if lineLayout.line.type === "lyrics"}
          {#if sectionLayout.section.type === "grid"}
            {#if showChords}
              <div class="song-grid whitespace-pre font-mono">
                {transposeGrid(lineLayout.line.raw)}
              </div>
            {/if}
          {:else}
            <div class="song-line">
              {#each lineLayout.chordWords as item, itemIndex (`${lineLayout.lineIndex}-${itemIndex}`)}
                {#if item.type === "space"}
                  <span class="song-space">{item.text}</span>
                {:else}
                  <span class="song-word" data-lyrics={item.lyrics}>
                    {#each item.segments as segment, segmentIndex (`${itemIndex}-${segmentIndex}`)}
                      {#if showChords && segment.chord}
                        <span
                          class={{
                            "chord-segment": true,
                            "chord-only": !segment.lyrics.trim(),
                          }}
                        >
                          <span class="chord-symbol">
                            {segment.chord
                              ? transposeForKeyAndCapo(
                                  segment.chord,
                                  sourceKey,
                                  targetKey,
                                  semitones,
                                  capo,
                                  displayNotation,
                                )
                              : "\u00a0"}
                          </span>
                          <span class="lyric-segment">
                            {segment.lyrics || "\u00a0"}
                          </span>
                        </span>
                      {:else if showChords && lineLayout.lineHasChords}
                        <span
                          class={{
                            "chord-segment": true,
                            "chord-only": !segment.lyrics.trim(),
                          }}
                        >
                          <span class="chord-symbol">&nbsp;</span>
                          <span class="lyric-segment">
                            {segment.lyrics || "\u00a0"}
                          </span>
                        </span>
                      {:else}
                        <span class="lyric-segment">{segment.lyrics}</span>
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

{#if paged}
  <article
    bind:this={root}
    class="reader paged-reader"
    style={`--song-size: ${fontSize}px`}
  >
    <PagedView bind:page bind:itemPages {onPageCount} {onPageChange}>
      {@render sectionItems()}
    </PagedView>
  </article>
{:else}
  <article bind:this={root} class="reader" style={`--song-size: ${fontSize}px`}>
    {@render sectionItems()}
  </article>
{/if}
