<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    tone?: "default" | "danger" | "success";
    class?: string;
    children: Snippet;
  }

  let { tone = "default", class: className = "", children }: Props = $props();
  const tones = {
    default: "border-neutral-200 dark:border-neutral-700",
    danger: "border-rose-300 dark:border-rose-800",
    success: "border-emerald-300 dark:border-emerald-800",
  };
</script>

<section
  class={`flex min-w-0 flex-col gap-3 rounded-xl border bg-white p-5 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_hr]:border-neutral-200 dark:[&_hr]:border-neutral-700 ${tones[tone]} ${className}`}
>
  {@render children()}
</section>
