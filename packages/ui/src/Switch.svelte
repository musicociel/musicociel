<script lang="ts">
  interface Props {
    checked: boolean;
    ariaLabel: string;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
    class?: string;
  }

  let {
    checked,
    ariaLabel,
    disabled = false,
    onChange,
    class: className = "",
  }: Props = $props();
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label={ariaLabel}
  title={ariaLabel}
  {disabled}
  onclick={() => onChange(!checked)}
  class={`inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:opacity-45 ${className}`}
>
  <span
    aria-hidden="true"
    class={`relative block h-5 w-9 rounded-full transition-colors ${
      checked
        ? "bg-brand-600 dark:bg-brand-500"
        : "bg-neutral-300 dark:bg-neutral-700"
    }`}
  >
    <span
      class={`absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow-sm transition-transform dark:bg-neutral-100 ${
        checked ? "translate-x-4" : ""
      }`}
    ></span>
  </span>
</button>
