<script lang="ts">
  import QRCode from "qrcode";
  import Button from "@musicociel/ui/Button.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    value: string;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
    onCopied?: () => void;
    onCopyFailed?: () => void;
  }

  let { value, t, onCopied, onCopyFailed }: Props = $props();
  let qrDataUrl = $state("");

  function legacyCopyAvailable(): boolean {
    try {
      return (
        typeof document.execCommand === "function" &&
        typeof document.queryCommandSupported === "function" &&
        document.queryCommandSupported("copy")
      );
    } catch {
      return false;
    }
  }

  let canCopy = $state(
    typeof navigator !== "undefined" &&
      typeof navigator.clipboard?.writeText === "function"
      ? true
      : typeof document !== "undefined" && legacyCopyAvailable(),
  );

  async function copy() {
    try {
      if (typeof navigator.clipboard?.writeText === "function") {
        await navigator.clipboard.writeText(value);
      } else if (legacyCopyAvailable()) {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.append(textarea);
        textarea.select();
        const copied = document.execCommand("copy");
        textarea.remove();
        if (!copied) throw new Error("copy_failed");
      } else {
        throw new Error("copy_unavailable");
      }
      onCopied?.();
    } catch {
      canCopy = false;
      onCopyFailed?.();
    }
  }

  $effect(() => {
    let cancelled = false;
    qrDataUrl = "";
    void QRCode.toDataURL(value, { width: 180, margin: 1 }).then((url) => {
      if (!cancelled) qrDataUrl = url;
    });
    return () => {
      cancelled = true;
    };
  });
</script>

<div
  class="grid gap-3 rounded-lg border border-brand-200 bg-brand-50 p-3 dark:border-brand-800 dark:bg-brand-950"
>
  <div class="flex flex-wrap items-start gap-4">
    <div class="grid min-w-56 flex-1 gap-2">
      <input
        class={`${inputClass} w-full`}
        readonly
        {value}
        onclick={(event) => event.currentTarget.select()}
      />
      <div class="flex flex-wrap items-center gap-3">
        {#if canCopy}
          <Button size="sm" variant="secondary" onclick={() => void copy()}>
            {t("copyLink")}
          </Button>
        {/if}
        {#if qrDataUrl}
          <details class="text-sm">
            <summary
              class="cursor-pointer font-medium text-brand-700 dark:text-brand-300"
            >
              {t("qrCode")}
            </summary>
            <img
              class="mt-2 size-36 rounded-lg bg-white p-2"
              src={qrDataUrl}
              alt={t("qrCode")}
            />
          </details>
        {/if}
      </div>
    </div>
  </div>
</div>
