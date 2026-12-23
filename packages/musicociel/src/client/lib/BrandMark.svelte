<script lang="ts">
  import * as m from "./paraglide/messages.js";

  const label = m.appName();
</script>

<a
  class="inline-flex h-7 w-7 shrink-0 items-center justify-center"
  href="/"
  aria-label={label}
>
  <img class="h-full w-full object-contain" src="/favicon.svg" alt="" />
  <span class="sr-only">{label}</span>
</a>
