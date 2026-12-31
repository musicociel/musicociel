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

<label
  class={`flex cursor-pointer items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100 ${disabled ? "opacity-60" : ""}`}
>
  <input
    class="mt-1 h-4 w-4 accent-amber-600"
    type="checkbox"
    checked={value === "admin"}
    {disabled}
    onchange={(event) =>
      (value = event.currentTarget.checked ? "admin" : "ordinary")}
  />
  <span class="grid gap-1">
    <span class="font-semibold">{t("adminLevel")}</span>
    <span class="text-xs leading-5">{t("adminLevelBypassesLocks")}</span>
  </span>
</label>
