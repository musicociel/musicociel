<script lang="ts">
  interface Option {
    value: string;
    label: string;
  }

  interface Props {
    ariaLabel: string;
    options: Option[];
    value: string;
    onChange: (value: string) => void;
    compactOnSmallScreen?: boolean;
  }

  let {
    ariaLabel,
    options,
    value,
    onChange,
    compactOnSmallScreen = false,
  }: Props = $props();
</script>

<div
  class={`inline-flex min-h-10 max-w-full flex-wrap items-center gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-800 ${compactOnSmallScreen ? "max-sm:min-h-8 max-sm:gap-0 max-sm:p-0" : ""}`}
  role="group"
  aria-label={ariaLabel}
>
  {#each options as option (option.value)}
    <button
      type="button"
      aria-pressed={value === option.value}
      onclick={() => onChange(option.value)}
      class={`min-h-9 rounded-md px-3 text-sm font-medium text-neutral-600 transition-colors hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-brand-500 aria-pressed:bg-white aria-pressed:text-brand-800 aria-pressed:shadow-sm dark:text-neutral-300 dark:hover:text-white dark:aria-pressed:bg-neutral-700 dark:aria-pressed:text-brand-200 ${compactOnSmallScreen ? "max-sm:min-h-8 max-sm:px-1 max-sm:text-[11px]" : ""}`}
    >
      {option.label}
    </button>
  {/each}
</div>
