<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { authClient } from "./api";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    device: { id: string; label: string };
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
    onChanged: () => Promise<void> | void;
  }

  let { device, t, onChanged }: Props = $props();
  const initialLabel = () => device.label;
  let label = $state(initialLabel());
  let confirming = $state(false);
  let busy = $state(false);
  let error = $state("");
  let notice = $state("");

  async function save(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await authClient.updateCurrentDevice({ label: label.trim() });
      notice = t("accessGranted");
      await onChanged();
    } catch {
      error = t("requestFailed");
    } finally {
      busy = false;
    }
  }

  async function forget() {
    busy = true;
    error = "";
    try {
      await authClient.forgetDevice();
      notice = t("deviceForgotten");
      confirming = false;
      await onChanged();
    } catch {
      error = t("requestFailed");
    } finally {
      busy = false;
    }
  }
</script>

<Card>
  <div class="grid gap-4">
    <div>
      <h2 class="text-lg font-semibold">{t("currentDevice")}</h2>
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {t("deviceHelp")}
      </p>
    </div>
    {#if error}<Alert variant="error">{error}</Alert>{/if}
    {#if notice}<Alert variant="success">{notice}</Alert>{/if}
    <form class="flex flex-wrap items-end gap-2" onsubmit={save}>
      <Field label={t("deviceLabel")}>
        <input class={inputClass} bind:value={label} required />
      </Field>
      <Button variant="secondary" type="submit" disabled={busy}>
        {t("save")}
      </Button>
    </form>
    {#if confirming}
      <div
        class="grid gap-2 rounded-lg border border-red-200 p-3 dark:border-red-900"
      >
        <p class="text-sm">{t("forgetDeviceConfirm")}</p>
        <div class="flex gap-2">
          <Button
            variant="danger"
            disabled={busy}
            onclick={() => void forget()}
          >
            {t("forgetDevice")}
          </Button>
          <Button variant="secondary" onclick={() => (confirming = false)}>
            {t("cancel")}
          </Button>
        </div>
      </div>
    {:else}
      <div>
        <Button variant="danger" onclick={() => (confirming = true)}>
          {t("forgetDevice")}
        </Button>
      </div>
    {/if}
  </div>
</Card>
