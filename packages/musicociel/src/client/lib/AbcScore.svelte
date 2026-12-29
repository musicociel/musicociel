<script lang="ts">
  import { onMount } from "svelte";
  import { prepareAbcForRender, rewriteAbcTuneChords } from "./abc.js";
  import { loadAbcjs } from "./abcjs-loader.js";
  import type { Notation } from "./song-layout.js";
  import * as m from "./paraglide/messages.js";

  interface Props {
    source: string;
    transposition?: number;
    displayNotation?: Notation;
    fontSize?: number;
    paginateSystems?: boolean;
  }

  let {
    source,
    transposition = 0,
    displayNotation,
    fontSize = 24,
    paginateSystems = false,
  }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let renderError = $state(false);
  let rendered = $state(false);
  let availableWidth = $state(500);
  let renderGeneration = 0;

  onMount(() => {
    const target = container;
    if (!target) return;
    const measuredElement = target.parentElement ?? target;
    const updateWidth = () => {
      const width = Math.floor(
        measuredElement.clientWidth || target.clientWidth,
      );
      if (width > 0) availableWidth = Math.max(260, width - 4);
    };
    const observer = new window.ResizeObserver(updateWidth);
    observer.observe(measuredElement);
    updateWidth();
    return () => observer.disconnect();
  });

  $effect(() => {
    const target = container;
    const rawSource = source;
    const shift = transposition;
    const notation = displayNotation;
    const currentFontSize = fontSize;
    const width = availableWidth;
    const paginated = paginateSystems;
    if (!target || !rawSource.trim()) {
      rendered = false;
      renderError = false;
      return;
    }

    const generation = ++renderGeneration;
    const timer = window.setTimeout(() => {
      const { abc, chordOutputNotation } = prepareAbcForRender(
        rawSource,
        notation,
      );
      const scale = Math.max(0.6, Math.min(1.6, currentFontSize / 24));
      void loadAbcjs()
        .then((abcjs) => {
          if (generation !== renderGeneration || !target.isConnected) return;
          target.innerHTML = "";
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
              scale,
              staffwidth: width,
              oneSvgPerLine: true,
              selectTypes: false,
              wrap: {
                minSpacing: 1.4,
                maxSpacing: 2.5,
                preferredMeasuresPerLine: width < 560 ? 3 : 4,
              },
              paddingtop: 4,
              paddingbottom: 8,
              paddingleft: 0,
              paddingright: 0,
              afterParsing(tune) {
                rewriteAbcTuneChords(tune, chordOutputNotation);
                return tune;
              },
            },
          );
          const systems = Array.from(
            target.querySelectorAll<HTMLDivElement>("div"),
          ).filter(
            (child) => child.firstElementChild?.tagName.toLowerCase() === "svg",
          );
          for (const system of systems) {
            system.classList.add("abc-score-system");
            if (paginated) system.dataset.pageItem = "";
            else delete system.dataset.pageItem;
          }
          renderError = systems.length === 0;
          rendered = !renderError;
        })
        .catch(() => {
          if (generation !== renderGeneration) return;
          renderError = true;
          rendered = false;
        });
    }, 120);

    return () => window.clearTimeout(timer);
  });
</script>

<div
  class="abc-score"
  data-abc-score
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
  .abc-score {
    width: 100%;
    min-width: 0;
  }

  .abc-score :global(.abc-score-system) {
    width: max-content;
    max-width: 100%;
    overflow: hidden;
  }

  .abc-score :global(.abc-score-system svg) {
    display: block;
    max-width: 100%;
    height: auto;
    color: inherit;
  }
</style>
