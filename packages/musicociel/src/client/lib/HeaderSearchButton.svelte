<script lang="ts">
  import { Search } from "@lucide/svelte";
  import * as m from "./paraglide/messages.js";
  import { GLOBAL_SEARCH_OPEN_EVENT } from "./header-search.js";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  function openGlobalSearch() {
    window.dispatchEvent(new Event(GLOBAL_SEARCH_OPEN_EVENT));
  }
</script>

<IconButton
  icon={Search}
  label={m.search()}
  class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
  onclick={openGlobalSearch}
/>
