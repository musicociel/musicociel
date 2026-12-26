<script lang="ts">
  import { asset, resolve } from "$app/paths";
  import * as m from "./paraglide/messages.js";

  const label = m.appName();
</script>

<a
  class="inline-flex h-7 w-7 shrink-0 items-center justify-center"
  href={resolve("/")}
  aria-label={label}
>
  <img class="h-full w-full object-contain" src={asset("favicon.svg")} alt="" />
  <span class="sr-only">{label}</span>
</a>
