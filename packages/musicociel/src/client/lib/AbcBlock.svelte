<script lang="ts">
  import { onMount } from "svelte";
  import { prepareAbcForRender, rewriteAbcTuneChords } from "./abc.js";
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
  }

  let {
    source,
    transposition = 0,
    displayNotation,
    scoreZoom = SCORE_ZOOM_DEFAULT,
  }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let renderError = $state(false);
  let rendered = $state(false);
  let availableWidth = $state(500);
  let renderGeneration = 0;

  onMount(() => {
    const target = container;
    if (!target) return;
    const pageItem = target.closest("[data-page-item]");
    const pagedView = target.closest(".paged-view");
    const measuredElement =
      pagedView instanceof HTMLElement
        ? pagedView
        : (target.parentElement ?? target);
    const updateWidth = () => {
      let width = Math.floor(measuredElement.clientWidth || target.clientWidth);
      if (pagedView instanceof HTMLElement && pageItem instanceof HTMLElement) {
        const style = window.getComputedStyle(target);
        const pageMargin = Number.parseFloat(
          style.getPropertyValue("--page-x-margin"),
        );
        if (Number.isFinite(pageMargin) && pageMargin > 0)
          width -= Math.floor(pageMargin * 2);
        const itemStyle = window.getComputedStyle(pageItem);
        width -= Math.floor(
          Number.parseFloat(itemStyle.paddingLeft) +
            Number.parseFloat(itemStyle.paddingRight),
        );
      } else if (target.parentElement) {
        const parentStyle = window.getComputedStyle(target.parentElement);
        width -= Math.floor(
          Number.parseFloat(parentStyle.paddingLeft) +
            Number.parseFloat(parentStyle.paddingRight),
        );
      }
      if (width > 0) availableWidth = Math.max(120, width);
    };
    const observer = new window.ResizeObserver(updateWidth);
    observer.observe(measuredElement);
    if (pageItem instanceof HTMLElement && pageItem !== measuredElement)
      observer.observe(pageItem);
    updateWidth();
    return () => observer.disconnect();
  });

  $effect(() => {
    const target = container;
    const rawSource = source;
    const shift = transposition;
    const notation = displayNotation;
    const currentScoreZoom = scoreZoom;
    const width = availableWidth;
    if (!target || !rawSource.trim()) {
      rendered = false;
      renderError = false;
      return;
    }

    const generation = ++renderGeneration;
    const { abc, chordOutputNotation } = prepareAbcForRender(
      rawSource,
      notation,
    );

    void loadAbcjs()
      .then((abcjs) => {
        if (generation !== renderGeneration || !target.isConnected) return;
        target.innerHTML = "";
        abcjs.renderAbc(target, abc, {
          add_classes: true,
          visualTranspose: shift,
          staffwidth: Math.max(1, scoreEngravingWidth(width, currentScoreZoom)),
          format: scoreMetadataFontFormat(currentScoreZoom),
          wrap: scoreAbcWrap(width),
          paddingtop: 4,
          paddingbottom: 8,
          paddingleft: 0,
          paddingright: 0,
          afterParsing(tune) {
            rewriteAbcTuneChords(tune, chordOutputNotation);
            return tune;
          },
        });
        target.style.height = "auto";
        target.style.overflow = "visible";
        const svg = target.querySelector("svg");
        if (svg) {
          if (!svg.getAttribute("viewBox")) {
            const width = Number.parseFloat(svg.getAttribute("width") ?? "");
            const height = Number.parseFloat(svg.getAttribute("height") ?? "");
            if (width > 0 && height > 0) {
              svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
            }
          }
          svg.style.width = `${width}px`;
          svg.style.maxWidth = "100%";
          svg.style.height = "auto";
          svg.style.display = "block";
        }
        renderError = !svg || svg.childElementCount === 0;
        rendered = !renderError;
      })
      .catch(() => {
        if (generation !== renderGeneration) return;
        renderError = true;
        rendered = false;
      });
  });
</script>

<div
  class="abc-block"
  data-abc-block
  data-abc-rendered={rendered ? "true" : undefined}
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
  .abc-block {
    width: 100%;
    min-width: 0;
  }
</style>
