<script lang="ts">
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import { X } from "@lucide/svelte";
  import * as m from "./paraglide/messages.js";

  interface ToastDetail {
    message: string;
    href?: string;
    linkLabel?: string;
  }

  let toast = $state<ToastDetail>();
  let timeout: ReturnType<typeof setTimeout> | undefined;

  onMount(() => {
    const showToast = (event: Event) => {
      const detail = (event as Event & { detail: ToastDetail }).detail;
      if (!detail || typeof detail.message !== "string") return;
      if (timeout) clearTimeout(timeout);
      toast = detail;
      timeout = setTimeout(() => {
        toast = undefined;
        timeout = undefined;
      }, 4_000);
    };
    window.addEventListener("musicociel:current-session-toast", showToast);
    return () => {
      window.removeEventListener("musicociel:current-session-toast", showToast);
      if (timeout) clearTimeout(timeout);
    };
  });

  function dismiss() {
    if (timeout) clearTimeout(timeout);
    timeout = undefined;
    toast = undefined;
  }
</script>

{#if toast}
  <div
    class="fixed inset-x-3 bottom-3 z-[200] mx-auto flex max-w-lg items-center gap-3 rounded-xl border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-900 shadow-lg dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    <span class="min-w-0 flex-1">{toast.message}</span>
    {#if toast.href && toast.linkLabel}
      <a
        href={resolve(toast.href.slice(1) as `session/${string}`)}
        class="shrink-0 font-semibold text-brand-700 underline dark:text-brand-300"
      >
        {toast.linkLabel}
      </a>
    {/if}
    <button
      type="button"
      aria-label={m.close()}
      onclick={dismiss}
      class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-800"
    >
      <X size={18} aria-hidden="true" />
    </button>
  </div>
{/if}
