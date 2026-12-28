<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    label: string;
    class?: string;
    children: Snippet;
  }

  let { label, class: className = "", children }: Props = $props();
</script>

<label class={`grid min-w-0 gap-1 ${className}`}>
  <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
    {label}
  </span>
  {@render children()}
</label>
