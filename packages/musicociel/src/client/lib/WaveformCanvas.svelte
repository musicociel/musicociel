<script lang="ts">
  import type { WaveformEnvelope } from "@musicociel/multitrack";

  interface Props {
    envelope: WaveformEnvelope | null;
    widthPx: number;
    peakColor: string;
    rmsColor: string;
  }

  let { envelope, widthPx, peakColor, rmsColor }: Props = $props();

  let canvas: HTMLCanvasElement | undefined = $state();

  $effect(() => {
    const el = canvas;
    if (!el) return;
    const cssWidth = Math.max(1, Math.round(widthPx));
    const cssHeight = el.clientHeight || 56;
    const dpr =
      typeof window !== "undefined"
        ? Math.min(2, window.devicePixelRatio || 1)
        : 1;
    const targetW = Math.max(1, Math.round(cssWidth * dpr));
    const targetH = Math.max(1, Math.round(cssHeight * dpr));
    if (el.width !== targetW || el.height !== targetH) {
      el.width = targetW;
      el.height = targetH;
    }

    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const mid = cssHeight / 2;
    const maxAmp = Math.max(4, mid - 2);

    // Subtle center zero-crossing guide
    ctx.fillStyle = peakColor;
    ctx.globalAlpha = 0.2;
    ctx.fillRect(0, mid - 0.5, cssWidth, 1);

    if (!envelope || envelope.maxs.length === 0) {
      ctx.globalAlpha = 1;
      return;
    }

    const cols = envelope.maxs.length;
    const colWidth = cssWidth / cols;
    const barW = Math.max(1, colWidth);

    // Exact min/max peak envelope (lighter outer shape)
    ctx.fillStyle = peakColor;
    ctx.globalAlpha = 0.45;
    for (let i = 0; i < cols; i += 1) {
      const top = mid - (envelope.maxs[i] ?? 0) * maxAmp;
      const bottom = mid - (envelope.mins[i] ?? 0) * maxAmp;
      const h = Math.max(1, bottom - top);
      ctx.fillRect(i * colWidth, top, barW, h);
    }

    // Inner RMS energy core (crisp, denser body)
    ctx.fillStyle = rmsColor;
    ctx.globalAlpha = 0.9;
    for (let i = 0; i < cols; i += 1) {
      const amp = (envelope.rms[i] ?? 0) * maxAmp;
      if (amp < 0.35) continue;
      ctx.fillRect(i * colWidth, mid - amp, barW, Math.max(1, amp * 2));
    }

    ctx.globalAlpha = 1;
  });
</script>

<canvas
  bind:this={canvas}
  class="block h-full w-full"
  aria-hidden="true"
  data-waveform-canvas
></canvas>
