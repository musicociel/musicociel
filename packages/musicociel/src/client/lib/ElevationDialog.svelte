<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig } from "#lib/api";
  import { completeElevation, watchElevationPending } from "#lib/elevation";

  let password = $state("");
  let busy = $state(false);
  let error = $state("");
  let config = $state<ApiConfig | undefined>();

  let pending = $state(false);
  const linkedProviders = $derived.by(() => {
    if (!config?.user) return [];
    const linked = new Set(
      config.user.identities.map((identity) => identity.provider),
    );
    return config.oidcProviders.filter(
      (provider) => linked.has(provider.id) && provider.signInAllowed !== false,
    );
  });
  const passwordAvailable = $derived(Boolean(config?.user?.localUsername));

  $effect(() =>
    watchElevationPending((active) => {
      pending = active;
      if (active) {
        password = "";
        error = "";
        config = undefined;
      }
    }),
  );

  $effect(() => {
    if (!pending || config) return;
    void loadApiConfig()
      .then((loaded) => {
        config = loaded;
      })
      .catch(() => {
        error = "load_failed";
      });
  });

  async function submitPassword(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      const response = await fetch("/api/auth/me/elevate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as
          { error?: string } | undefined;
        error = body?.error ?? "request_failed";
        return;
      }
      password = "";
      config = undefined;
      completeElevation(true);
    } catch {
      error = "request_failed";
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
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
    window.location.assign(url.href);
  }

  function cancel() {
    password = "";
    error = "";
    config = undefined;
    completeElevation(false);
  }
</script>

{#if pending}
  <div
    class="fixed inset-0 z-[130] grid place-items-center bg-neutral-950/40 p-4"
    role="presentation"
  >
    <div
      class="w-full max-w-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-elevation-title"
    >
      <Card>
        <div class="grid gap-4">
          <div class="grid gap-1">
            <h2 id="app-elevation-title" class="text-lg font-semibold">
              {m.elevationRequiredTitle()}
            </h2>
            <p class="text-sm text-neutral-600 dark:text-neutral-300">
              {m.elevationRequiredDescription()}
            </p>
          </div>
          {#if error}
            <Alert variant="error">
              {error === "invalid_credentials"
                ? m.invalidCredentials()
                : error === "local_password_not_allowed"
                  ? m.localPasswordNotAllowed()
                  : m.elevationFailed()}
            </Alert>
          {/if}
          {#if passwordAvailable}
            <form class="grid gap-3" onsubmit={submitPassword}>
              <Field label={m.password()}>
                <input
                  class={inputClass}
                  type="password"
                  autocomplete="current-password"
                  bind:value={password}
                  required
                />
              </Field>
              <Button variant="primary" type="submit" disabled={busy}>
                {m.reauthenticate()}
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
                  {m.reauthenticateWithProvider({ provider: provider.name })}
                </Button>
              {/each}
            </div>
          {/if}
          {#if config && !passwordAvailable && linkedProviders.length === 0}
            <Alert variant="error">{m.noReauthenticationMethod()}</Alert>
          {/if}
          <div>
            <Button variant="secondary" type="button" onclick={cancel}>
              {m.cancel()}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  </div>
{/if}
