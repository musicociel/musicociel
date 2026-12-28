<script module lang="ts">
  let abcjsPromise: Promise<typeof import("abcjs")> | undefined;

  function loadAbcjs() {
    abcjsPromise ??= import("abcjs");
    return abcjsPromise;
  }
</script>

<script lang="ts">
  import { prepareAbcForRender, rewriteAbcTuneChords } from "./abc.js";
  import type { Notation } from "./song-layout.js";
  import * as m from "./paraglide/messages.js";

  interface Props {
    source: string;
    transposition?: number;
    displayNotation?: Notation;
    fontSize?: number;
  }

  let {
    source,
    transposition = 0,
    displayNotation,
    fontSize = 24,
  }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let renderError = $state(false);
  let rendered = $state(false);
  let renderGeneration = 0;

  $effect(() => {
    const target = container;
    const rawSource = source;
    const shift = transposition;
    const notation = displayNotation;
    const currentFontSize = fontSize;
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
    const scale = Math.max(0.6, Math.min(1.6, currentFontSize / 24));

    void loadAbcjs()
      .then((abcjs) => {
        if (generation !== renderGeneration || !target.isConnected) return;
        target.innerHTML = "";
        abcjs.renderAbc(target, abc, {
          add_classes: true,
          visualTranspose: shift,
          scale,
          staffwidth: 500,
          paddingtop: 4,
          paddingbottom: 8,
          paddingleft: 0,
          paddingright: 0,
          afterParsing(tune) {
            rewriteAbcTuneChords(tune, chordOutputNotation);
            return tune;
          },
        });
        const svg = target.querySelector("svg");
        if (svg && !svg.getAttribute("viewBox")) {
          const width = Number.parseFloat(svg.getAttribute("width") ?? "");
          const height = Number.parseFloat(svg.getAttribute("height") ?? "");
          if (width > 0 && height > 0) {
            svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
          }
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
