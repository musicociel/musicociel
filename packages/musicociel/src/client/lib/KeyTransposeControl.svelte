<script lang="ts">
  import type { Notation } from "@musicociel/chords";
  import * as m from "./paraglide/messages.js";
  import { keyTransposeOptions } from "./song-layout.js";
  import StepperControl from "./ui/StepperControl.svelte";

  interface Props {
    label: string;
    resetLabel: string;
    sourceKey?: string;
    value: number | undefined;
    defaultValue?: number;
    display?: Notation;
    disabled?: boolean;
    onChange: (value: number) => void;
    onReset?: () => void;
  }

  let {
    label,
    resetLabel,
    sourceKey,
    value,
    defaultValue = 0,
    display,
    disabled = false,
    onChange,
    onReset,
  }: Props = $props();

  const selectedValue = $derived(value ?? defaultValue);
  const options = $derived(keyTransposeOptions(sourceKey, display));

  function optionLabel(option: (typeof options)[number]): string {
    const shift =
      option.value === 0
        ? m.original()
        : option.value > 0
          ? `+${option.value}`
          : `−${Math.abs(option.value)}`;
    return option.displayKey ? `${option.displayKey} (${shift})` : shift;
  }

  function reset() {
    if (onReset) onReset();
    else onChange(defaultValue);
  }
</script>

<StepperControl
  {label}
  value={selectedValue}
  min={-5}
  max={6}
  wrap
  resetVisible={value !== undefined && value !== defaultValue}
  {resetLabel}
  {disabled}
  {onChange}
  onReset={reset}
>
  <select
    aria-label={label}
    value={selectedValue}
    {disabled}
    onchange={(event) => onChange(Number(event.currentTarget.value))}
    class="h-8 w-[7.5rem] min-w-0 rounded-md border border-neutral-200 bg-white px-1 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
  >
    {#each options as option (option.value)}
      <option value={option.value}>{optionLabel(option)}</option>
    {/each}
  </select>
</StepperControl>
