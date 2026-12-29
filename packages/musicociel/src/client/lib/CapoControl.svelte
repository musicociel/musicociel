<script lang="ts">
  import StepperControl from "@musicociel/ui/StepperControl.svelte";

  interface Props {
    label: string;
    resetLabel: string;
    value: number | undefined;
    defaultValue: number;
    disabled?: boolean;
    onChange: (value: number) => void;
    onReset?: () => void;
  }

  let {
    label,
    resetLabel,
    value,
    defaultValue,
    disabled = false,
    onChange,
    onReset,
  }: Props = $props();

  const selectedValue = $derived(value ?? defaultValue);

  function reset() {
    if (onReset) onReset();
    else onChange(defaultValue);
  }
</script>

<StepperControl
  {label}
  value={selectedValue}
  min={-11}
  max={11}
  prefix={label}
  resetVisible={value !== undefined && value !== defaultValue}
  {resetLabel}
  {disabled}
  {onChange}
  onReset={reset}
>
  <output
    aria-label={label}
    data-control-value="capo"
    class="min-w-8 px-1 text-center text-sm font-semibold tabular-nums text-neutral-800 dark:text-neutral-100"
    aria-live="polite"
  >
    {selectedValue}
  </output>
</StepperControl>
