<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import LinkButton from "@musicociel/ui/LinkButton.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import {
    authClient,
    loadJoinInfo,
    resolveJoin,
    type JoinInfo,
    type UiConfig,
  } from "./api";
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

  type Kind = "invite" | "pass" | "device" | "invalid";
  const kind: Kind = $derived(
    query.i ? "invite" : query.p ? "pass" : query.c ? "device" : "invalid",
  );
  const secret = $derived(query.i ?? query.p ?? query.c ?? "");

  let status = $state<"loading" | "ready" | "done" | "error">("loading");
  let message = $state("");
  let redirect = $state("/");
  let mode = $state<"signup" | "login">("signup");
  let username = $state("");
  let displayName = $state("");
  let password = $state("");
  let confirmPassword = $state("");
  let passwordValid = $state(false);
  let busy = $state(false);
  let deviceCode = $state("");
  let inviteInfo = $state<JoinInfo | undefined>();
  let inviteInfoRequested = false;
  let autoRedeemAttempted = false;

  function errorText(code: string): string {
    if (!code) return t("accessLinkInvalid");
    if (code === "invalid_credentials") return t("invalidCredentials");
    if (code === "forbidden") return t("forbidden");
    if (code.startsWith("invalid_") || code === "not_found")
      return t("accessLinkInvalid");
    return `${t("requestFailed")} (${code})`;
  }

  async function finish(
    kind: "invite" | "pass" | "device",
    grants?: Array<{ scope: string; roles: string[] }>,
    deviceId?: string,
  ) {
    redirect = await resolveJoin({
      kind,
      ...(grants ? { grants } : {}),
      ...(deviceId ? { deviceId } : {}),
      params: query,
    });
    await onChanged();
    status = "done";
  }

  async function redeemBearer() {
    try {
      if (kind === "pass") {
        const result = await authClient.redeemPass(secret);
        message = t("guestPassActivated");
        await finish("pass", result.pass.grants);
      } else if (kind === "device") {
        const result = await authClient.redeemPairing(secret);
        deviceCode = result.device.code;
        message = t("devicePaired");
        await finish("device", undefined, result.device.id);
      }
    } catch (cause) {
      status = "error";
      message = errorText(cause instanceof Error ? cause.message : "");
    }
  }

  async function redeemInviteSignedIn() {
    autoRedeemAttempted = true;
    try {
      const outcome = await authClient.redeemInvite(secret);
      message = t("accessGranted");
      await finish("invite", outcome.grants);
    } catch (cause) {
      status = "error";
      message = errorText(cause instanceof Error ? cause.message : "");
    }
  }

  async function submitInvite(event: Event) {
    event.preventDefault();
    if (mode === "signup" && !passwordValid) return;
    autoRedeemAttempted = true;
    busy = true;
    message = "";
    try {
      if (mode === "signup") {
        await authClient.signup({
          username: username.trim(),
          name: displayName.trim() || username.trim(),
          password,
          inviteSecret: secret,
        });
        message = t("accessGranted");
        await finish("invite", inviteInfo?.grants);
      } else {
        await authClient.login(username.trim(), password);
        await redeemInviteSignedIn();
      }
    } catch (cause) {
      message = errorText(cause instanceof Error ? cause.message : "");
      if (status !== "error") status = "ready";
    } finally {
      busy = false;
    }
  }

  function oidcUrl(provider: string): string {
    const url = new URL("/auth/oidc/start", window.location.origin);
    url.searchParams.set("provider", provider);
    url.searchParams.set("invite", secret);
    url.searchParams.set("returnTo", window.location.href);
    return url.href;
  }

  async function loadInviteInfo() {
    try {
      inviteInfo = await loadJoinInfo({ kind: "invite", secret });
    } catch {
      inviteInfo = { valid: false, error: "request_failed" };
    }
  }

  $effect(() => {
    if (autoRedeemAttempted) return;
    if (kind === "invalid") {
      autoRedeemAttempted = true;
      status = "error";
      message = t("accessLinkInvalid");
    } else if (kind === "pass" || kind === "device") {
      autoRedeemAttempted = true;
      void redeemBearer();
    } else if (config.user) {
      autoRedeemAttempted = true;
      void redeemInviteSignedIn();
    } else {
      if (!inviteInfo) {
        if (!inviteInfoRequested) {
          inviteInfoRequested = true;
          void loadInviteInfo();
        }
        return;
      }
      if (!inviteInfo.valid) {
        autoRedeemAttempted = true;
        status = "error";
        message = errorText(inviteInfo.error ?? "invalid_invite");
        return;
      }
      if (inviteInfo.localSignup === false && mode === "signup") mode = "login";
      status = "ready";
    }
  });
</script>

<div class="mx-auto grid max-w-xl gap-4 py-8">
  <div class="grid gap-1 text-center">
    <h1 class="text-2xl font-semibold">{t("joinTitle")}</h1>
    <p class="text-sm text-neutral-600 dark:text-neutral-300">
      {t("joinIntro")}
    </p>
  </div>

  {#if status === "loading"}
    <Card><p>{t("accessLinkChecking")}</p></Card>
  {:else if status === "error"}
    <Alert variant="error">{message}</Alert>
  {:else if status === "done"}
    <Alert variant="success">{message}</Alert>
    <Card>
      <div class="grid gap-3">
        {#if deviceCode}
          <p class="text-sm text-neutral-600 dark:text-neutral-300">
            {t("verificationCode")} <strong>{deviceCode}</strong>
          </p>
        {/if}
        <LinkButton variant="primary" href={redirect}>
          {t("continue")}
        </LinkButton>
      </div>
    </Card>
  {:else}
    {#if message}
      <Alert variant="error">{message}</Alert>
    {/if}
    <Card>
      <div class="grid gap-4">
        {#if inviteInfo?.localSignup !== false}
          <div
            class="grid grid-cols-2 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-800"
          >
            <button
              type="button"
              class={`rounded-md px-3 py-2 text-sm font-medium ${mode === "signup" ? "bg-white shadow-sm dark:bg-neutral-950" : ""}`}
              onclick={() => (mode = "signup")}
            >
              {t("newAccount")}
            </button>
            <button
              type="button"
              class={`rounded-md px-3 py-2 text-sm font-medium ${mode === "login" ? "bg-white shadow-sm dark:bg-neutral-950" : ""}`}
              onclick={() => (mode = "login")}
            >
              {t("existingAccount")}
            </button>
          </div>
        {/if}
        <form class="grid gap-4" onsubmit={submitInvite}>
          <Field label={t("username")}>
            <input
              class={inputClass}
              bind:value={username}
              autocomplete="username"
              required
            />
          </Field>
          {#if mode === "signup"}
            <Field label={t("displayName")}>
              <input
                class={inputClass}
                bind:value={displayName}
                autocomplete="name"
              />
            </Field>
          {/if}
          {#if mode === "signup"}
            <PasswordFields
              bind:password
              bind:confirm={confirmPassword}
              bind:valid={passwordValid}
              policy={config.passwordPolicy}
              {t}
            />
          {:else}
            <Field label={t("password")}>
              <input
                class={inputClass}
                type="password"
                bind:value={password}
                autocomplete="current-password"
                required
              />
            </Field>
          {/if}
          <Button variant="primary" type="submit" disabled={busy}>
            {mode === "signup" ? t("createAccount") : t("signIn")}
          </Button>
        </form>
      </div>
    </Card>
    {#if config.providers.length > 0}
      <div class="grid gap-2">
        {#each config.providers.filter((provider) => inviteInfo?.oidcProviders?.includes(provider.id) ?? true) as provider (provider.id)}
          <a
            class="flex min-h-11 items-center justify-center rounded-lg border border-neutral-300 bg-white px-4 text-sm font-medium shadow-sm hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:bg-neutral-800"
            href={oidcUrl(provider.id)}
          >
            {t("signInWith", { name: provider.name })}
          </a>
        {/each}
      </div>
    {/if}
  {/if}
</div>
