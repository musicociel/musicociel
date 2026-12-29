<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import {
    authClient,
    completeElevation,
    elevationChallenge,
    type UiConfig,
  } from "./api";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    config: UiConfig;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let { config, t }: Props = $props();
  let password = $state("");
  let busy = $state(false);
  let error = $state("");

  const challenge = $derived($elevationChallenge);
  const linkedProviders = $derived.by(() => {
    const linked = new Set(
      config.user?.identities.map((identity) => identity.provider) ?? [],
    );
    return config.providers.filter(
      (provider) => linked.has(provider.id) && provider.signInAllowed !== false,
    );
  });
  const passwordAvailable = $derived(
    Boolean(config.user?.localUsername) && config.canUseLocalPassword !== false,
  );

  async function submitPassword(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await authClient.elevate(password);
      password = "";
      completeElevation(true);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "request_failed";
    } finally {
      busy = false;
    }
  }

  function reauthenticate(provider: string) {
    const url = new URL("/auth/oidc/start", window.location.origin);
    url.searchParams.set("provider", provider);
    url.searchParams.set("reauth", "1");
    url.searchParams.set(
      "returnTo",
      `${window.location.pathname}${window.location.search}`,
    );
    window.location.assign(url.href);
  }
</script>

{#if challenge}
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-neutral-950/40 p-4"
    role="presentation"
  >
    <div
      class="w-full max-w-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="elevation-title"
    >
      <Card>
        <div class="grid gap-4">
          <div class="grid gap-1">
            <h2 id="elevation-title" class="text-lg font-semibold">
              {t("elevationRequiredTitle")}
            </h2>
            <p class="text-sm text-neutral-600 dark:text-neutral-300">
              {t("elevationRequiredDescription")}
            </p>
          </div>
          {#if error}
            <Alert variant="error">
              {error === "invalid_credentials"
                ? t("invalidCredentials")
                : t("requestFailed")}
            </Alert>
          {/if}
          {#if passwordAvailable}
            <form class="grid gap-3" onsubmit={submitPassword}>
              <Field label={t("password")}>
                <input
                  class={inputClass}
                  type="password"
                  autocomplete="current-password"
                  bind:value={password}
                  required
                />
              </Field>
              <Button variant="primary" type="submit" disabled={busy}>
                {t("reauthenticate")}
              </Button>
            </form>
          {/if}
          {#if linkedProviders.length > 0}
            <div class="grid gap-2">
              {#each linkedProviders as provider (provider.id)}
                <Button
                  variant="secondary"
                  type="button"
                  onclick={() => reauthenticate(provider.id)}
                >
                  {t("reauthenticateWithProvider", { provider: provider.name })}
                </Button>
              {/each}
            </div>
          {/if}
          {#if !passwordAvailable && linkedProviders.length === 0}
            <Alert variant="error">{t("noReauthenticationMethod")}</Alert>
          {/if}
          <div>
            <Button
              variant="secondary"
              type="button"
              onclick={() => completeElevation(false)}
            >
              {t("cancel")}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  </div>
{/if}
