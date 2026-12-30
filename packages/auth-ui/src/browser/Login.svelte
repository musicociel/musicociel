<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { safeSameOriginUrl } from "@musicociel/auth";
  import { authClient, type UiConfig } from "./api";
  import type { AuthApiError } from "@musicociel/auth/client";
  import PasswordFields from "./PasswordFields.svelte";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    config: UiConfig;
    query: Record<string, string>;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
    onChanged: () => Promise<void> | void;
  }

  let { config, query, t, onChanged }: Props = $props();

  const initialUsername = () => query.username ?? "";
  const initialMode = () =>
    query.reset ? ("reset" as const) : ("login" as const);
  const initialError = () => query.error ?? "";
  let username = $state(initialUsername());
  let displayName = $state("");
  let password = $state("");
  let identifier = $state("");
  let newPassword = $state("");
  let newConfirm = $state("");
  let newPasswordValid = $state(false);
  let signupConfirm = $state("");
  let signupPasswordValid = $state(false);
  let mode = $state<
    "login" | "signup" | "forgot" | "sent" | "reset" | "force-change"
  >(initialMode());
  let busy = $state(false);
  let error = $state(initialError());
  let notice = $state("");
  let forcedResetToken = $state("");
  let verifyAttempted = false;

  const returnTo = $derived(safeSameOriginUrl(query.returnTo) ?? "/");

  function errorText(code: string): string {
    if (code === "invalid_credentials") return t("invalidCredentials");
    if (code === "local_password_not_allowed")
      return t("localPasswordNotAllowed");
    if (code === "account_disabled") return t("accountDisabled");
    if (code === "forbidden") return t("forbidden");
    if (code === "elevation_required") return t("elevationRequiredDescription");
    return code ? `${t("requestFailed")} (${code})` : "";
  }

  function providerUrl(provider: string): string {
    const url = new URL("/auth/oidc/start", window.location.origin);
    url.searchParams.set("provider", provider);
    url.searchParams.set("returnTo", returnTo);
    return url.href;
  }

  function passwordChangeToken(cause: unknown): string {
    const apiError = cause as Partial<AuthApiError> | undefined;
    const details = apiError?.details as
      { resetToken?: unknown } | undefined | null;
    return apiError?.code === "password_change_required" &&
      typeof details?.resetToken === "string"
      ? details.resetToken
      : "";
  }

  async function submitLogin(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await authClient.login(username.trim(), password);
      await onChanged();
      window.location.assign(returnTo);
    } catch (cause) {
      const token = passwordChangeToken(cause);
      if (token) {
        forcedResetToken = token;
        password = "";
        newPassword = "";
        newConfirm = "";
        mode = "force-change";
      } else {
        error = cause instanceof Error ? cause.message : "";
      }
    } finally {
      busy = false;
    }
  }

  async function submitForcedPasswordChange(event: Event) {
    event.preventDefault();
    if (!forcedResetToken || !newPasswordValid) return;
    busy = true;
    error = "";
    try {
      await authClient.resetPassword(forcedResetToken, newPassword);
      await authClient.login(username.trim(), newPassword);
      await onChanged();
      window.location.assign(returnTo);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "";
    } finally {
      busy = false;
    }
  }

  async function submitSignup(event: Event) {
    event.preventDefault();
    if (!signupPasswordValid) return;
    busy = true;
    error = "";
    try {
      await authClient.signup({
        username: username.trim(),
        password,
        name: displayName.trim() || username.trim(),
      });
      await onChanged();
      window.location.assign(returnTo);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "";
    } finally {
      busy = false;
    }
  }

  async function submitForgot(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await authClient.forgotPassword(identifier.trim());
      mode = "sent";
      notice = t("resetLinkSent");
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "";
    } finally {
      busy = false;
    }
  }

  async function submitReset(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await authClient.resetPassword(query.reset ?? "", newPassword);
      notice = t("passwordUpdated");
      mode = "login";
      password = "";
      newConfirm = "";
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "";
    } finally {
      busy = false;
    }
  }

  $effect(() => {
    const token = query.verify;
    if (!token || verifyAttempted) return;
    verifyAttempted = true;
    void authClient
      .verifyEmail(token)
      .then(async () => {
        notice = t("emailVerified");
        await onChanged();
      })
      .catch((cause) => {
        error = cause instanceof Error ? cause.message : "";
      });
  });
</script>

<div class="mx-auto grid max-w-md gap-4 py-8">
  <div class="grid gap-1 text-center">
    <h1 class="text-2xl font-semibold">{t("loginTitle")}</h1>
    {#if config.user}
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {t("signedInAs", { name: config.user.name })}
      </p>
    {/if}
  </div>

  {#if error}
    <Alert variant="error">{errorText(error) || error}</Alert>
  {/if}
  {#if notice}
    <Alert variant="success">{notice}</Alert>
  {/if}

  {#if config.user && !query.reset}
    <Card>
      <div class="grid gap-3">
        <p>{t("signedInAs", { name: config.user.name })}</p>
        <div class="flex flex-wrap gap-2">
          <Button
            variant="primary"
            onclick={() => window.location.assign(returnTo)}
          >
            {t("continue")}
          </Button>
          <Button
            variant="secondary"
            onclick={() => window.location.assign("/auth/account")}
          >
            {t("accountTitle")}
          </Button>
        </div>
      </div>
    </Card>
  {:else if mode === "signup"}
    <Card>
      <form class="grid gap-4" onsubmit={submitSignup}>
        <h2 class="text-lg font-semibold">{t("createAccount")}</h2>
        <Field label={t("username")}>
          <input
            class={inputClass}
            bind:value={username}
            autocomplete="username"
            required
          />
        </Field>
        <Field label={t("displayName")}>
          <input
            class={inputClass}
            bind:value={displayName}
            autocomplete="name"
          />
        </Field>
        <PasswordFields
          bind:password
          bind:confirm={signupConfirm}
          bind:valid={signupPasswordValid}
          policy={config.passwordPolicy}
          {t}
        />
        <div class="flex flex-wrap gap-2">
          <Button
            variant="primary"
            type="submit"
            disabled={busy || !signupPasswordValid}
          >
            {t("createAccount")}
          </Button>
          <Button
            variant="secondary"
            type="button"
            onclick={() => (mode = "login")}
          >
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Card>
  {:else if mode === "forgot" || mode === "sent"}
    <Card>
      <form class="grid gap-4" onsubmit={submitForgot}>
        <Field label={t("username") + " / " + t("email")}>
          <input
            class={inputClass}
            bind:value={identifier}
            autocomplete="username"
            required
          />
        </Field>
        <div class="flex flex-wrap gap-2">
          <Button variant="primary" type="submit" disabled={busy}>
            {t("sendResetLink")}
          </Button>
          <Button
            variant="secondary"
            type="button"
            onclick={() => (mode = "login")}
          >
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Card>
  {:else if mode === "force-change"}
    <Card>
      <form class="grid gap-4" onsubmit={submitForcedPasswordChange}>
        <div class="grid gap-1">
          <h2 class="text-lg font-semibold">
            {t("passwordChangeRequiredTitle")}
          </h2>
          <p class="text-sm text-neutral-600 dark:text-neutral-300">
            {t("passwordChangeRequiredDescription")}
          </p>
        </div>
        <PasswordFields
          bind:password={newPassword}
          bind:confirm={newConfirm}
          bind:valid={newPasswordValid}
          policy={config.passwordPolicy}
          {t}
        />
        <Button
          variant="primary"
          type="submit"
          disabled={busy || !newPasswordValid}
        >
          {t("setNewPassword")}
        </Button>
      </form>
    </Card>
  {:else if mode === "reset"}
    <Card>
      <form class="grid gap-4" onsubmit={submitReset}>
        <h2 class="text-lg font-semibold">{t("resetPassword")}</h2>
        <PasswordFields
          bind:password={newPassword}
          bind:confirm={newConfirm}
          bind:valid={newPasswordValid}
          policy={config.passwordPolicy}
          {t}
        />
        <Button
          variant="primary"
          type="submit"
          disabled={busy || !newPasswordValid}
        >
          {t("setNewPassword")}
        </Button>
      </form>
    </Card>
  {:else}
    <Card>
      <form class="grid gap-4" onsubmit={submitLogin}>
        <Field label={t("username")}>
          <input
            class={inputClass}
            bind:value={username}
            autocomplete="username"
            required
          />
        </Field>
        <Field label={t("password")}>
          <input
            class={inputClass}
            type="password"
            bind:value={password}
            autocomplete="current-password"
            required
          />
        </Field>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <Button variant="primary" type="submit" disabled={busy}>
            {t("signIn")}
          </Button>
          {#if config.passwordResetAvailable}
            <button
              type="button"
              class="text-sm font-medium text-brand-700 underline dark:text-brand-300"
              onclick={() => {
                identifier = username;
                mode = "forgot";
              }}
            >
              {t("forgotPassword")}
            </button>
          {/if}
        </div>
        {#if config.publicLocalSignup}
          <button
            type="button"
            class="justify-self-start text-sm font-medium text-brand-700 underline dark:text-brand-300"
            onclick={() => (mode = "signup")}
          >
            {t("createAccount")}
          </button>
        {/if}
      </form>
    </Card>
  {/if}

  {#if config.providers.length > 0 && !config.user}
    <div class="grid gap-2">
      {#each config.providers.filter((provider) => provider.signInAllowed !== false) as provider (provider.id)}
        <a
          class="flex min-h-11 items-center justify-center rounded-lg border border-neutral-300 bg-white px-4 text-sm font-medium shadow-sm hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:bg-neutral-800"
          href={providerUrl(provider.id)}
        >
          {t("signInWith", { name: provider.name })}
        </a>
      {/each}
    </div>
  {/if}
</div>
