<script lang="ts">
  import type { SongFormat } from "../../../core/index.js";
  import * as m from "../paraglide/messages.js";

  interface Props {
    value: SongFormat;
    onChange: (format: SongFormat) => void;
    disabled?: boolean;
    includeNotation?: boolean;
  }

  let {
    value,
    onChange,
    disabled = false,
    includeNotation = false,
  }: Props = $props();
</script>

<label class="flex items-center gap-2 text-xs font-medium">
  {m.inlineSongFormat()}
  <select
    {value}
    {disabled}
    onchange={(event) => {
      const select = event.currentTarget;
      onChange(select.value as SongFormat);
      select.value = value;
    }}
    class="min-h-9 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
  >
    <option value="chordpro">{m.formatChordPro()}</option>
    <option value="opensong">{m.formatOpenSong()}</option>
    {#if includeNotation}
      <option value="abc">{m.formatABC()}</option>
      <option value="nwctxt">{m.formatNWCTXT()}</option>
    {/if}
  </select>
</label>
