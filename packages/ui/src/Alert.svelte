<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    variant?: "error" | "success" | "warning";
    class?: string;
    children: Snippet;
  }

  let { variant = "error", class: className = "", children }: Props = $props();
  const variants = {
    error:
      "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200",
    success:
      "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
    warning:
      "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200",
  };
</script>

<div
  role={variant === "error" ? "alert" : "status"}
  class={`rounded-lg border px-3 py-2 text-sm ${variants[variant]} ${className}`}
>
  {@render children()}
</div>
