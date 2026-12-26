<script lang="ts">
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import {
    loadApiConfig,
    type AuthCapabilities,
    type UserIdentity,
  } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";
  import Button from "#lib/ui/Button.svelte";

  const PENDING_JOIN_KEY = "musicociel.pendingJoinSecret";

  let auth = $state<AuthCapabilities>({
    hasLocalAccounts: false,
    allowLocalSignup: false,
    oidcProviders: [],
  });
  let loading = $state(true);
  let currentUser = $state<UserIdentity | undefined>(undefined);
  let unlinkingKey = $state("");
  let mode = $state<"login" | "signup">("login");
  let inviteSecret = $state<string | undefined>(undefined);
  let inviteAllowsSignup = $state(false);
  let returnTo = $state("/");
  let username = $state("");
  let displayName = $state("");
  let password = $state("");
  let submitting = $state(false);
  let error = $state("");

  function safeReturnTo(raw: string | null): string {
    if (!raw || raw.length > 2048) return "/";
    if (!/^\/(?:[^/\\]|$)/u.test(raw)) return "/";
    if (/[\p{Cc}\\]/u.test(raw)) return "/";
    try {
      const parsed = new URL(raw, window.location.origin);
      if (
        parsed.origin !== window.location.origin ||
        parsed.pathname.startsWith("//")
      )
        return "/";
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return "/";
    }
  }

  onMount(async () => {
    const params = new URLSearchParams(window.location.search);
    returnTo = safeReturnTo(params.get("returnTo"));
    const errParam = params.get("error");
    if (errParam === "oidc_failed") error = m.oidcSignInFailed();
    else if (errParam === "identity_already_linked")
      error = m.identityAlreadyLinked();
    else if (errParam === "account_disabled") error = m.accountDisabled();
    const manage = params.get("manage") === "1";
    if (params.get("mode") === "signup") mode = "signup";
    const pendingSecret =
      window.sessionStorage.getItem(PENDING_JOIN_KEY) ?? undefined;
    if (pendingSecret && params.get("invite") === "1") {
      inviteSecret = pendingSecret;
      inviteAllowsSignup = true;
    }
    try {
      const config = await loadApiConfig();
      if (config.auth) auth = config.auth;
      if (config.user) {
        if (!manage && !errParam) {
          await goto(returnTo);
          return;
        }
        currentUser = config.user;
      }
    } finally {
      loading = false;
    }
  });

  async function unlinkIdentity(provider: string, subject: string) {
    unlinkingKey = `${provider}:${subject}`;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/me/identities/${encodeURIComponent(provider)}/${encodeURIComponent(subject)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        error = body.error ?? m.error();
        return;
      }
      const config = await loadApiConfig();
      currentUser = config.user;
    } catch {
      error = m.error();
    } finally {
      unlinkingKey = "";
    }
  }

  async function submitLocal(event: Event) {
    event.preventDefault();
    submitting = true;
    error = "";
    try {
      const endpoint =
        mode === "signup" ? "/api/auth/signup" : "/api/auth/login";
      const payload =
        mode === "signup"
          ? {
              username: username.trim(),
              name: displayName.trim() || undefined,
              password,
              ...(inviteSecret ? { inviteSecret } : {}),
            }
          : {
              username: username.trim(),
              password,
            };
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        error =
          body.error === "invalid_credentials"
            ? m.invalidCredentials()
            : (body.error ?? m.error());
        return;
      }
      const data = (await response.json().catch(() => ({}))) as {
        redeemed?: boolean;
      };
      if (data.redeemed) {
        window.sessionStorage.removeItem(PENDING_JOIN_KEY);
        window.location.assign(returnTo.startsWith("/join") ? "/" : returnTo);
        return;
      }
      window.location.assign(returnTo);
    } catch {
      error = m.error();
    } finally {
      submitting = false;
    }
  }

  let canSignup = $derived(auth.allowLocalSignup || inviteAllowsSignup);
  let showLocalForm = $derived(
    auth.hasLocalAccounts || auth.allowLocalSignup || inviteAllowsSignup,
  );
</script>

<svelte:head>
  <title>{mode === "signup" ? m.signUp() : m.signIn()} · {m.appName()}</title>
</svelte:head>

<div
  class="mx-auto grid min-h-full w-full max-w-sm content-center gap-4 px-4 py-8"
>
  <h1 class="text-xl font-bold text-neutral-900 dark:text-neutral-100">
    {currentUser
      ? m.connectedAccounts()
      : mode === "signup"
        ? m.signUp()
        : m.signIn()}
  </h1>

  {#if error}
    <p
      role="alert"
      class="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
    >
      {error}
    </p>
  {/if}

  {#if !loading && currentUser}
    <div class="grid gap-3">
      {#if currentUser.localUsername}
        <div
          class="flex items-center justify-between rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-sm dark:border-neutral-800 dark:bg-neutral-900"
        >
          <span>{m.localUser()}: <code>{currentUser.localUsername}</code></span>
        </div>
      {/if}
      {#each currentUser.identities ?? [] as ident (`${ident.provider}:${ident.subject}`)}
        <div
          class="flex items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-sm dark:border-neutral-800 dark:bg-neutral-900"
        >
          <span class="truncate">
            <strong>{ident.provider}</strong>: {ident.username ?? ident.subject}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={unlinkingKey === `${ident.provider}:${ident.subject}`}
            onclick={() => void unlinkIdentity(ident.provider, ident.subject)}
          >
            {m.disconnectProvider()}
          </Button>
        </div>
      {/each}
      {#if auth.oidcProviders.length > 0}
        <div class="grid gap-2 pt-1">
          {#each auth.oidcProviders as provider (provider.id)}
            <a
              href={`/auth/link?provider=${encodeURIComponent(provider.id)}&returnTo=${encodeURIComponent("/login?manage=1")}`}
              class="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 bg-white px-4 text-sm font-semibold text-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            >
              {m.connectProvider({ provider: provider.name })}
            </a>
          {/each}
        </div>
      {/if}
    </div>
  {:else if !loading}
    {#if auth.oidcProviders.length > 0}
      <div class="grid gap-2">
        {#each auth.oidcProviders as provider (provider.id)}
          <a
            href={`/auth/login?provider=${encodeURIComponent(provider.id)}&returnTo=${encodeURIComponent(returnTo)}`}
            class="flex min-h-11 items-center justify-center rounded-xl bg-brand-700 px-4 text-sm font-semibold text-white hover:bg-brand-800"
          >
            {m.signInWith({ provider: provider.name })}
          </a>
        {/each}
      </div>
    {/if}

    {#if showLocalForm}
      <form onsubmit={submitLocal} class="grid gap-3">
        <label class="grid gap-1 text-sm font-medium">
          <span>{m.username()}</span>
          <input
            type="text"
            bind:value={username}
            required
            autocomplete="username"
            autocapitalize="none"
            class="min-h-11 rounded-xl border border-neutral-300 bg-white px-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
          />
        </label>
        {#if mode === "signup"}
          <label class="grid gap-1 text-sm font-medium">
            <span>{m.displayName()}</span>
            <input
              type="text"
              bind:value={displayName}
              autocomplete="name"
              class="min-h-11 rounded-xl border border-neutral-300 bg-white px-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            />
          </label>
        {/if}
        <label class="grid gap-1 text-sm font-medium">
          <span>{m.password()}</span>
          <input
            type="password"
            bind:value={password}
            required
            minlength={mode === "signup" ? 8 : undefined}
            autocomplete={mode === "signup"
              ? "new-password"
              : "current-password"}
            class="min-h-11 rounded-xl border border-neutral-300 bg-white px-3 text-base text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
          />
        </label>
        <Button type="submit" disabled={submitting}>
          {mode === "signup" ? m.signUp() : m.signIn()}
        </Button>
      </form>

      {#if canSignup}
        <button
          type="button"
          onclick={() => {
            mode = mode === "signup" ? "login" : "signup";
            error = "";
          }}
          class="text-center text-sm font-medium text-brand-700 hover:underline dark:text-brand-300"
        >
          {mode === "signup" ? m.signIn() : m.signUp()}
        </button>
      {/if}
    {/if}
  {/if}
</div>
