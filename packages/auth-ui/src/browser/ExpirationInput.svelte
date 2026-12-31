<script lang="ts">
  import { ChevronDown } from "@lucide/svelte";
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

  const primaryPresets = [
    [15, "duration15Minutes"],
    [60, "duration1Hour"],
    [120, "duration2Hours"],
    [720, "duration12Hours"],
    [1440, "duration24Hours"],
    [2880, "duration48Hours"],
    [10080, "duration7Days"],
  ] as const;
  const advancedPresets = [
    [43200, "duration30Days"],
    [129600, "duration90Days"],
  ] as const;
  const presets = [...primaryPresets, ...advancedPresets];

  function isPreset(minutes: number): boolean {
    if (!value) return false;
    return (
      Math.abs(Date.parse(value) - (Date.now() + minutes * 60_000)) < 90_000
    );
  }

  const modeFor = (current: string | null): "preset" | "custom" | "never" => {
    if (current === null) return allowNever ? "never" : "custom";
    return presets.some(
      ([minutes]) =>
        Math.abs(Date.parse(current) - (Date.now() + minutes * 60_000)) <
        90_000,
    )
      ? "preset"
      : "custom";
  };
  let mode = $state<"preset" | "custom" | "never">(modeFor(value));
  let internalValue = $state<string | null>(value);
  let advancedOpened = $state(false);

  $effect(() => {
    if (value === internalValue) return;
    internalValue = value;
    mode = modeFor(value);
  });

  function commit(next: string | null) {
    value = next;
    internalValue = next;
  }
  const showAdvanced = $derived(
    advancedOpened ||
      mode !== "preset" ||
      advancedPresets.some(([minutes]) => isPreset(minutes)),
  );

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

  function choosePreset(minutes: number) {
    mode = "preset";
    commit(futureIso(minutes));
  }

  function chooseCustom() {
    mode = "custom";
    if (!value || Date.parse(value) <= Date.now()) commit(futureIso(60));
  }

  function customChanged(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const time = new Date(input.value).getTime();
    if (Number.isFinite(time)) commit(new Date(time).toISOString());
  }

  function optionClass(active: boolean): string {
    return `rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
      active
        ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
        : "border-neutral-200 bg-white text-neutral-700 hover:border-brand-300 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
    }`;
  }
</script>

<div class="grid gap-2">
  <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
    {t("expiration")}
  </span>
  <div class="flex flex-wrap gap-1.5" role="group" aria-label={t("expiration")}>
    {#each primaryPresets as [minutes, key] (minutes)}
      <button
        type="button"
        class={optionClass(mode === "preset" && isPreset(minutes))}
        aria-pressed={mode === "preset" && isPreset(minutes)}
        onclick={() => choosePreset(minutes)}
      >
        {t(key)}
      </button>
    {/each}
    {#if !showAdvanced}
      <button
        type="button"
        class={`${optionClass(false)} inline-flex items-center gap-1`}
        aria-expanded="false"
        onclick={() => (advancedOpened = true)}
      >
        {t("moreExpirationOptions")}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
    {/if}
    {#if showAdvanced}
      {#each advancedPresets as [minutes, key] (minutes)}
        <button
          type="button"
          class={optionClass(mode === "preset" && isPreset(minutes))}
          aria-pressed={mode === "preset" && isPreset(minutes)}
          onclick={() => choosePreset(minutes)}
        >
          {t(key)}
        </button>
      {/each}
      <button
        type="button"
        class={optionClass(mode === "custom")}
        aria-pressed={mode === "custom"}
        onclick={chooseCustom}
      >
        {t("customExpiration")}
      </button>
      {#if allowNever}
        <button
          type="button"
          class={optionClass(mode === "never")}
          aria-pressed={mode === "never"}
          onclick={() => {
            mode = "never";
            commit(null);
          }}
        >
          {t("noExpiration")}
        </button>
      {/if}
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
