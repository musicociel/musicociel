<script lang="ts">
  import type { AuthUiMessages } from "./messages";

  interface Props {
    value?: "ordinary" | "admin";
    disabled?: boolean;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let { value = $bindable("ordinary"), disabled = false, t }: Props = $props();
</script>

<div class="grid gap-1.5">
  <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
    {t("level")}
  </span>
  <div
    class="flex flex-wrap rounded-lg bg-neutral-100 p-1 dark:bg-neutral-800"
    role="radiogroup"
  >
    {#each ["ordinary", "admin"] as level (level)}
      <label
        class={`flex-1 cursor-pointer rounded-md px-3 py-1.5 text-center text-xs font-medium ${
          value === level
            ? "bg-white text-neutral-950 shadow-sm dark:bg-neutral-950 dark:text-white"
            : "text-neutral-600 dark:text-neutral-300"
        } ${disabled ? "opacity-60" : ""}`}
      >
        <input
          class="sr-only"
          type="radio"
          name="grant-level"
          checked={value === level}
          {disabled}
          onchange={() => (value = level as "ordinary" | "admin")}
        />
        {level === "admin" ? t("adminLevel") : t("ordinary")}
      </label>
    {/each}
  </div>
</div>
