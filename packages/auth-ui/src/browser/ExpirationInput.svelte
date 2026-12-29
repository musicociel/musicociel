<script lang="ts">
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import type { AuthUiMessages } from "./messages";
  import { formatAuthUiDateTime } from "./api";

  interface Props {
    value: string | null;
    allowNever?: boolean;
    locale: string;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let {
    value = $bindable(null),
    allowNever = false,
    locale,
    t,
  }: Props = $props();

  const presets = [
    [15, "duration15Minutes"],
    [60, "duration1Hour"],
    [120, "duration2Hours"],
    [720, "duration12Hours"],
    [1440, "duration24Hours"],
    [2880, "duration48Hours"],
    [10080, "duration7Days"],
    [43200, "duration30Days"],
    [129600, "duration90Days"],
  ] as const;

  const initialMode = (): "preset" | "custom" | "never" => {
    if (value === null) return allowNever ? "never" : "custom";
    return presets.some(([minutes]) => isPreset(minutes)) ? "preset" : "custom";
  };
  let mode = $state<"preset" | "custom" | "never">(initialMode());

  function futureIso(minutes: number): string {
    return new Date(Date.now() + minutes * 60_000).toISOString();
  }

  function localInputValue(iso: string | null): string {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function isPreset(minutes: number): boolean {
    if (!value) return false;
    return (
      Math.abs(Date.parse(value) - (Date.now() + minutes * 60_000)) < 90_000
    );
  }

  function choosePreset(minutes: number) {
    mode = "preset";
    value = futureIso(minutes);
  }

  function chooseCustom() {
    mode = "custom";
    if (!value || Date.parse(value) <= Date.now()) value = futureIso(60);
  }

  function customChanged(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const time = new Date(input.value).getTime();
    if (Number.isFinite(time)) value = new Date(time).toISOString();
  }
</script>

<div class="grid gap-2">
  <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
    {t("expiration")}
  </span>
  <div class="flex flex-wrap gap-1.5" role="group" aria-label={t("expiration")}>
    {#each presets as [minutes, key] (minutes)}
      <button
        type="button"
        class={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
          mode === "preset" && isPreset(minutes)
            ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
            : "border-neutral-200 bg-white text-neutral-700 hover:border-brand-300 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
        }`}
        aria-pressed={mode === "preset" && isPreset(minutes)}
        onclick={() => choosePreset(minutes)}
      >
        {t(key)}
      </button>
    {/each}
    <button
      type="button"
      class={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
        mode === "custom"
          ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
          : "border-neutral-200 bg-white text-neutral-700 hover:border-brand-300 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
      }`}
      aria-pressed={mode === "custom"}
      onclick={chooseCustom}
    >
      {t("customExpiration")}
    </button>
    {#if allowNever}
      <button
        type="button"
        class={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
          mode === "never"
            ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
            : "border-neutral-200 bg-white text-neutral-700 hover:border-brand-300 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
        }`}
        aria-pressed={mode === "never"}
        onclick={() => {
          mode = "never";
          value = null;
        }}
      >
        {t("noExpiration")}
      </button>
    {/if}
  </div>
  {#if mode === "custom"}
    <Field label={t("customExpiration")}>
      <input
        class={inputClass}
        type="datetime-local"
        value={localInputValue(value)}
        min={localInputValue(new Date().toISOString())}
        onchange={customChanged}
        required
      />
    </Field>
  {/if}
  {#if mode !== "never" && value}
    <p class="text-xs text-neutral-500 dark:text-neutral-400">
      {t("expiresAt", { date: formatAuthUiDateTime(value, locale) })}
    </p>
  {/if}
</div>
