<script lang="ts">
  import type { Snippet } from "svelte";
  import { dismissDialogOnEscape } from "./dialog-escape.js";
  import {
    dialogFocusableSelector,
    dialogFocusTarget,
  } from "./dialog-focus.js";

  interface Props {
    title: string;
    onClose: () => void;
    children: Snippet;
  }

  let { title, onClose, children }: Props = $props();
  const focusable = dialogFocusableSelector;

  function portal(node: HTMLElement) {
    document.body.append(node);
    return () => {
      if (node.isConnected) node.remove();
    };
  }

  function trapFocus(node: HTMLElement) {
    const previous = document.activeElement;
    requestAnimationFrame(() => dialogFocusTarget(node).focus());
    const handleKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const elements = [...node.querySelectorAll<HTMLElement>(focusable)];
      const index = elements.indexOf(document.activeElement as HTMLElement);
      const next = index + (event.shiftKey ? -1 : 1);
      event.preventDefault();
      elements.at(next % elements.length)?.focus();
    };
    node.addEventListener("keydown", handleKeydown);
    return () => {
      node.removeEventListener("keydown", handleKeydown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }
</script>

<div
  class="fixed inset-0 z-[110] flex items-end justify-center bg-black/40 sm:items-center sm:p-4"
  {@attach portal}
>
  <div
    class="grid w-full max-w-md gap-4 rounded-t-2xl bg-white p-4 text-neutral-900 shadow-2xl sm:rounded-2xl dark:bg-neutral-900 dark:text-neutral-100"
    role="dialog"
    aria-modal="true"
    aria-label={title}
    {@attach dismissDialogOnEscape(onClose)}
    {@attach trapFocus}
  >
    <h2 class="text-base font-semibold">{title}</h2>
    <div data-dialog-body class="grid gap-4">
      {@render children()}
    </div>
  </div>
</div>
