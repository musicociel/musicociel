<script lang="ts">
  import { asset, resolve } from "$app/paths";
  import * as m from "./paraglide/messages.js";

  interface Props {
    class?: string;
  }

  let { class: className = "" }: Props = $props();
  const label = m.appName();
</script>

<a
  class={`inline-flex h-7 w-7 shrink-0 items-center justify-center ${className}`}
  href={resolve("/")}
  aria-label={label}
>
  <img class="h-full w-full object-contain" src={asset("favicon.svg")} alt="" />
  <span class="sr-only">{label}</span>
</a>
