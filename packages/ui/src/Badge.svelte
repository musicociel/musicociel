<script lang="ts">
  interface Props {
    variant?: "brand" | "neutral" | "success" | "danger";
    class?: string;
    children: import("svelte").Snippet;
  }

  let {
    variant = "neutral",
    class: className = "",
    children,
  }: Props = $props();
  const variants = {
    brand: "bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-200",
    neutral:
      "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200",
    success:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
    danger: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  };
</script>

<span
  class={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${variants[variant]} ${className}`}
>
  {@render children()}
</span>
