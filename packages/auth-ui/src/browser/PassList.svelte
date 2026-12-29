<script lang="ts">
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import { formatAuthUiDate } from "./api";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    passes: Array<{ linkId: string; label: string; expires: string }>;
    locale: string;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
    onForget: () => Promise<void> | void;
  }

  let { passes, locale, t, onForget }: Props = $props();
</script>

<Card>
  <div class="grid gap-3">
    <h2 class="text-lg font-semibold">{t("temporaryAccess")}</h2>
    <ul class="grid gap-2">
      {#each passes as pass (pass.linkId)}
        <li
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
        >
          <span class="min-w-0">
            <span class="block truncate font-medium">{pass.label}</span>
            <span class="text-xs text-neutral-500 dark:text-neutral-400">
              {t("expires")}: {formatAuthUiDate(pass.expires, locale)}
            </span>
          </span>
        </li>
      {/each}
    </ul>
    <div>
      <Button size="sm" variant="secondary" onclick={() => void onForget()}>
        {t("forgetTemporaryAccess")}
      </Button>
    </div>
  </div>
</Card>
