<script lang="ts">
  import * as m from "../paraglide/messages.js";
  import type { ConversionWarning } from "../song-convert.js";
  import Alert from "@musicociel/ui/Alert.svelte";

  let { warnings }: { warnings: ConversionWarning[] } = $props();

  const messages = {
    directive: m.conversionDirective,
    block: m.conversionBlock,
    comment: m.conversionComment,
    chord: m.conversionChord,
    characters: m.conversionCharacters,
    section: m.conversionSection,
    field: m.conversionField,
    presentation: m.conversionPresentation,
    layout: m.conversionLayout,
  };
</script>

{#if warnings.length}
  <Alert variant="warning" class="max-h-32 overflow-auto">
    <p class="font-medium">{m.conversionLossy()}</p>
    <ul class="list-disc pl-4">
      {#each warnings as warning (warning.code)}
        <li>{messages[warning.code]({ names: warning.names.join(", ") })}</li>
      {/each}
    </ul>
  </Alert>
{/if}
