<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    href: string;
    class?: string;
    role?: string;
    children: Snippet;
  }

  let { href, class: className = "", role, children }: Props = $props();
</script>

<!-- Auth pages are server routes outside the SvelteKit router. -->
<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
<a {href} {role} target="_blank" rel="noopener noreferrer" class={className}>
  {@render children()}
</a>
