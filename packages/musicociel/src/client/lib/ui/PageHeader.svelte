<script lang="ts">
  import type { ComponentProps, Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import HeaderStart from "../HeaderStart.svelte";

  interface Props extends HTMLAttributes<HTMLElement> {
    start?: ComponentProps<typeof HeaderStart>;
    children: Snippet;
  }

  let {
    start = {},
    children,
    class: className = "",
    ...rest
  }: Props = $props();
</script>

<header
  class={`z-20 flex h-11 shrink-0 items-center gap-1 border-b border-neutral-200 bg-white px-2 md:h-12 md:gap-2 md:px-4 dark:border-neutral-800 dark:bg-neutral-900 ${className}`}
  {...rest}
>
  <HeaderStart {...start} />
  {@render children()}
</header>
