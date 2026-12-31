<script lang="ts">
  import type { Snippet } from "svelte";
  import { X } from "@lucide/svelte";
  import IconButton from "./IconButton.svelte";
  import IconLink from "./IconLink.svelte";
  import { navigationClick } from "./navigation-click.js";
  import {
    dialogFocusableSelector,
    dialogFocusTarget,
  } from "./dialog-focus.js";

  interface Props {
    open: boolean;
    title: string;
    closeLabel: string;
    onClose: () => void;
    closeHref?: string;
    fullScreen?: boolean;
    id?: string;
    children: Snippet;
  }

  let {
    open,
    title,
    closeLabel,
    onClose,
    closeHref,
    fullScreen = false,
    id,
    children,
  }: Props = $props();
  let panel: HTMLElement | undefined = $state();

  $effect(() => {
    if (!open || !panel) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    const target = dialogFocusTarget(panel);
    requestAnimationFrame(() => target.focus());

    function handleKeydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        const dialogs = document.querySelectorAll<HTMLElement>(
          '[role="dialog"][aria-modal="true"]',
        );
        if (dialogs.item(dialogs.length - 1) !== panel) return;
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const elements = Array.from(
        panel.querySelectorAll<HTMLElement>(dialogFocusableSelector),
      ).filter((element) => element.getClientRects().length > 0);
      if (!elements.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      if (event.shiftKey && document.activeElement === elements[0]) {
        event.preventDefault();
        elements.at(-1)?.focus();
      } else if (
        !event.shiftKey &&
        document.activeElement === elements.at(-1)
      ) {
        event.preventDefault();
        elements[0]?.focus();
      }
    }

    document.addEventListener("keydown", handleKeydown);
    return () => {
      document.removeEventListener("keydown", handleKeydown);
      previousFocus?.focus();
    };
  });
</script>

{#if open}
  <div class="fixed inset-0 z-40">
    <button
      type="button"
      aria-label={closeLabel}
      class="absolute inset-0 h-full w-full bg-neutral-950/35 backdrop-blur-[1px]"
      onclick={onClose}
    ></button>
    <div
      {id}
      bind:this={panel}
      class={`absolute z-10 flex min-h-0 flex-col overflow-hidden border border-neutral-200 bg-white shadow-2xl dark:border-neutral-700 dark:bg-neutral-900 ${
        fullScreen
          ? "inset-0 h-dvh max-h-none rounded-none"
          : "inset-x-0 bottom-0 max-h-[88dvh] rounded-t-2xl md:inset-y-0 md:left-auto md:right-0 md:h-dvh md:max-h-none md:w-[min(28rem,92vw)] md:rounded-none md:rounded-l-2xl"
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabindex="-1"
    >
      <header
        class="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-4 py-3 dark:border-neutral-800"
      >
        <h2 class="text-base font-semibold text-neutral-900 dark:text-white">
          {title}
        </h2>
        {#if closeHref}
          <IconLink
            icon={X}
            label={closeLabel}
            href={closeHref}
            onclick={(event) => navigationClick(event, onClose)}
          />
        {:else}
          <IconButton icon={X} label={closeLabel} onclick={onClose} />
        {/if}
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto p-4" data-dialog-body>
        {@render children()}
      </div>
    </div>
  </div>
{/if}
