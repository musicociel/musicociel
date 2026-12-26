<script lang="ts">
  import { safeSameOriginUrl } from "@musicociel/auth";
  import { page } from "$app/state";
  import { getContext, onMount } from "svelte";
  import { APP_HEADER_CONTEXT, type AppHeaderContext } from "#lib/app-header";
  import { apiErrorMessage } from "#lib/api-errors";
  import { formatDate } from "#lib/format-date";
  import {
    appBaseUrl,
    appLink,
    appLinkParams,
    loadApiConfig,
    logoutAccount,
    notifyAuthChanged,
    type ApiConfig,
  } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";

  interface PatItem {
    id: string;
    label: string;
    prefix: string;
    createdAt: string;
    lastUsedAt?: string;
    expiresAt?: string;
    scopes: Array<{ scope: string; roles: string[] }>;
  }

  let config = $state<ApiConfig | undefined>(undefined);
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");

  // Sign-in form
  let username = $state("");
  let password = $state("");
  let submitting = $state(false);

  // Personal Account (linked local password + PATs)
  let localUsername = $state("");
  let localPassword = $state("");
  let pats = $state<PatItem[]>([]);
  let patLabel = $state("");
  let patExpiresDays = $state("90");
  let createdPatToken = $state("");
  let recoveryMode = $state<
    "login" | "forgot" | "forgot-sent" | "reset" | "verify"
  >("login");
  let recoveryIdentifier = $state("");
  let recoveryPassword = $state("");
  let oneTimeToken = $state("");
  let accountEmail = $state("");
  let lastProcessedRecoveryHash: string | undefined;

  const returnTo = $derived(appLinkParams(page.url.hash).get("returnTo"));
  const safeReturnTo = $derived(safeSameOriginUrl(returnTo));

  function oidcUrl(path: string, provider: string, target: string): string {
    const url = new URL(path, page.url.href);
    url.searchParams.set("provider", provider);
    url.searchParams.set("returnTo", target);
    return url.href;
  }

  async function refresh() {
    loading = true;
    error = "";
    try {
      config = await loadApiConfig();
      accountEmail = config.user?.email ?? "";
      if (config.user) {
        const res = await fetch("/api/auth/tokens", { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as PatItem[] | { tokens?: PatItem[] };
          pats = Array.isArray(data) ? data : (data.tokens ?? []);
        }
      }
    } catch {
      error = m.accountStatusLoadFailed();
    } finally {
      loading = false;
    }
  }

  function clearRecoveryFragment() {
    window.history.replaceState(null, "", appLink(appBaseUrl(), "/login"));
  }

  async function verifyEmailToken(token: string) {
    const res = await fetch("/api/auth/email/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (res.ok) {
      notice = m.emailVerificationSuccess();
      clearRecoveryFragment();
      await refresh();
      notifyAuthChanged();
    } else {
      error = m.emailVerificationInvalid();
    }
  }

  function handleRecoveryHash(hash = window.location.hash) {
    if (hash === lastProcessedRecoveryHash) return;
    lastProcessedRecoveryHash = hash;
    const params = appLinkParams(hash);
    const resetToken = params.get("reset");
    const verifyToken = params.get("verify");
    const errorCode = params.get("error");
    const manageAccount = params.get("manage") === "1";
    error = errorCode
      ? apiErrorMessage(errorCode, () => m.invalidCredentials())
      : "";
    notice = "";
    if (resetToken) {
      oneTimeToken = resetToken;
      recoveryMode = "reset";
    } else if (verifyToken) {
      oneTimeToken = verifyToken;
      recoveryMode = "verify";
      void verifyEmailToken(verifyToken);
    } else if (manageAccount && config?.user) {
      recoveryMode = "login";
    } else if (recoveryMode === "reset" || recoveryMode === "verify") {
      oneTimeToken = "";
      recoveryMode = "login";
    }
  }

  onMount(() => {
    const handleHashChange = () => handleRecoveryHash();
    window.addEventListener("hashchange", handleHashChange);
    void refresh();
    return () => window.removeEventListener("hashchange", handleHashChange);
  });

  $effect(() => {
    if (typeof window !== "undefined") handleRecoveryHash(page.url.hash);
  });

  async function signIn(event: Event) {
    event.preventDefault();
    submitting = true;
    error = "";
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: unknown;
        };
        error = apiErrorMessage(data.error, () => m.invalidCredentials());
        return;
      }
      if (returnTo) {
        const target = safeReturnTo
          ? new URL(safeReturnTo, window.location.origin)
          : undefined;
        if (
          target?.origin === window.location.origin &&
          target.hash.startsWith("#/")
        ) {
          window.location.href = target.href;
        } else {
          window.location.href = appLink(appBaseUrl(), "/");
        }
        return;
      }
      await refresh();
      notifyAuthChanged();
    } finally {
      submitting = false;
    }
  }

  async function requestPasswordReset(event: Event) {
    event.preventDefault();
    error = "";
    const res = await fetch("/api/auth/password/forgot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: recoveryIdentifier.trim() }),
    });
    if (res.status === 429) {
      error = m.passwordResetFailed();
      return;
    }
    if (!res.ok) {
      error = m.passwordResetFailed();
      return;
    }
    recoveryMode = "forgot-sent";
  }

  async function submitPasswordReset(event: Event) {
    event.preventDefault();
    error = "";
    const res = await fetch("/api/auth/password/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: oneTimeToken,
        password: recoveryPassword,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      error = apiErrorMessage(data.error, () => m.passwordResetFailed());
      return;
    }
    clearRecoveryFragment();
    oneTimeToken = "";
    recoveryPassword = "";
    recoveryMode = "login";
    notice = m.passwordResetSuccess();
    await refresh();
    notifyAuthChanged();
  }

  async function updateEmail(event: Event) {
    event.preventDefault();
    error = "";
    notice = "";
    const res = await fetch("/api/auth/me/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: accountEmail.trim() }),
    });
    if (!res.ok) {
      error = m.emailUpdateFailed();
      return;
    }
    await refresh();
    notice = config?.mail
      ? m.emailVerificationSent()
      : m.emailSavedWithoutMail();
  }

  async function signOut() {
    await logoutAccount();
    notifyAuthChanged();
    pats = [];
    createdPatToken = "";
    await refresh();
  }

  async function linkLocal(event: Event) {
    event.preventDefault();
    error = "";
    notice = "";
    const res = await fetch("/api/auth/me/local", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: localUsername.trim(),
        password: localPassword,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      error = apiErrorMessage(data.error, () => m.localLoginFailed());
      return;
    }
    localUsername = "";
    localPassword = "";
    notice = m.localLoginUpdated();
    await refresh();
    notifyAuthChanged();
  }

  async function unlinkOidc(provider: string, subject: string) {
    error = "";
    notice = "";
    const res = await fetch(
      `/api/auth/me/identities/${encodeURIComponent(provider)}/${encodeURIComponent(subject)}`,
      { method: "DELETE" },
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      error = apiErrorMessage(data.error, () =>
        m.lastSignInMethodCannotUnlink(),
      );
      return;
    }
    notice = m.identityUnlinked();
    await refresh();
    notifyAuthChanged();
  }

  async function createPat(event: Event) {
    event.preventDefault();
    error = "";
    createdPatToken = "";
    const days = Number(patExpiresDays);
    const body: Record<string, unknown> = {
      label: patLabel.trim() || m.gitToken(),
    };
    if (Number.isFinite(days) && days > 0) {
      body.expiresInDays = days;
    }
    const res = await fetch("/api/auth/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      error = apiErrorMessage(data.error, () =>
        m.personalAccessTokenCreateFailed(),
      );
      return;
    }
    const data = (await res.json()) as { token: string };
    createdPatToken = data.token;
    patLabel = "";
    await refresh();
  }

  async function revokePat(id: string) {
    await fetch(`/api/auth/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await refresh();
  }
  const appHeader = getContext<AppHeaderContext>(APP_HEADER_CONTEXT);

  $effect(() => {
    appHeader.setTitle(config?.user ? m.personalAccount() : m.signIn());
    return () => appHeader.setTitle();
  });
</script>

<svelte:head>
  <title>
    {m.accountPageTitle({
      title: config?.user ? m.account() : m.signIn(),
    })}
  </title>
</svelte:head>

<div class="account-page">
  {#if error}
    <p class="status error" role="alert">{error}</p>
  {/if}
  {#if notice}
    <p class="status notice" role="status">{notice}</p>
  {/if}

  {#if loading}
    <p class="muted">{m.loading()}…</p>
  {:else if recoveryMode === "forgot"}
    <section class="card">
      <h2>{m.forgotPasswordTitle()}</h2>
      <form class="stack" onsubmit={requestPasswordReset}>
        <label class="field">
          <span>{m.usernameOrEmail()}</span>
          <input
            type="text"
            bind:value={recoveryIdentifier}
            autocomplete="username"
            required
          />
        </label>
        <Button type="submit" variant="primary">{m.sendResetLink()}</Button>
      </form>
      <Button variant="secondary" onclick={() => (recoveryMode = "login")}>
        {m.backToSignIn()}
      </Button>
    </section>
  {:else if recoveryMode === "forgot-sent"}
    <section class="card">
      <h2>{m.forgotPasswordTitle()}</h2>
      <p>{m.forgotPasswordConfirmation()}</p>
      <Button variant="secondary" onclick={() => (recoveryMode = "login")}>
        {m.backToSignIn()}
      </Button>
    </section>
  {:else if recoveryMode === "reset"}
    <section class="card">
      <h2>{m.forgotPasswordTitle()}</h2>
      <form class="stack" onsubmit={submitPasswordReset}>
        <label class="field">
          <span>{m.newPassword()}</span>
          <input
            type="password"
            bind:value={recoveryPassword}
            minlength="8"
            autocomplete="new-password"
            required
          />
        </label>
        <Button type="submit" variant="primary">{m.setNewPassword()}</Button>
      </form>
    </section>
  {:else if recoveryMode === "verify"}
    <section class="card">
      <h2>{m.emailVerified()}</h2>
      <p role={error ? "alert" : "status"}>
        {error || notice || m.emailVerificationFailed()}
      </p>
      <Button variant="secondary" onclick={() => (recoveryMode = "login")}>
        {m.backToSignIn()}
      </Button>
    </section>
  {:else if !config?.user}
    <section class="card">
      <h2>{m.signInWithLocalAccount()}</h2>
      <form class="stack" onsubmit={signIn}>
        <label class="field">
          <span>{m.username()}</span>
          <input
            type="text"
            bind:value={username}
            autocomplete="username"
            required
          />
        </label>
        <label class="field">
          <span>{m.password()}</span>
          <input
            type="password"
            bind:value={password}
            autocomplete="current-password"
            required
          />
        </label>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? m.signingIn() : m.signIn()}
        </Button>
      </form>
      {#if config?.mail}
        <Button
          variant="secondary"
          onclick={() => {
            recoveryMode = "forgot";
            error = "";
            notice = "";
          }}
        >
          {m.forgotPassword()}
        </Button>
      {/if}

      {#if config && config.oidcProviders.length > 0}
        <hr />
        <h3>{m.orSignInWith()}</h3>
        <div class="row">
          {#each config.oidcProviders as provider (provider.id)}
            <!-- eslint-disable svelte/no-navigation-without-resolve -->
            <a
              class="oidc-link"
              href={oidcUrl(
                "/auth/login",
                provider.id,
                safeReturnTo ?? appLink(appBaseUrl(), "/"),
              )}
            >
              {m.continueWithProvider({ name: provider.name })}
            </a>
            <!-- eslint-enable svelte/no-navigation-without-resolve -->
          {/each}
        </div>
      {/if}
    </section>
  {:else}
    <section class="card">
      <div class="card-head">
        <div>
          <h2>{config.user.name}</h2>
          <p class="muted">
            {#if config.user.localUsername}
              {m.localUsernameLabel()} <code>{config.user.localUsername}</code>
            {:else}
              {m.oidcAccount()}
            {/if}
            {#if config.isAdmin}
              <Badge>{m.adminBadge()}</Badge>
            {/if}
          </p>
        </div>
        <Button onclick={signOut}>{m.signOut()}</Button>
      </div>
    </section>

    <section class="card">
      <h2>{m.emailAddress()}</h2>
      {#if config.user.email}
        <Badge>
          {config.user.emailVerified ? m.emailVerified() : m.emailNotVerified()}
        </Badge>
      {/if}
      <form class="row" onsubmit={updateEmail}>
        <input
          type="email"
          autocomplete="email"
          bind:value={accountEmail}
          required
        />
        <Button type="submit" variant="primary">
          {config.mail && config.user.email && !config.user.emailVerified
            ? m.resendVerificationEmail()
            : m.saveEmail()}
        </Button>
      </form>
    </section>

    <section class="card">
      <h2>{m.linkedSignInMethods()}</h2>
      <div class="stack">
        {#if config.user.identities.length > 0}
          <ul class="item-list">
            {#each config.user.identities as id (`${id.provider}:${id.subject}`)}
              <li>
                <span>
                  <strong>{id.provider}</strong>
                  <span class="muted">({id.username || id.subject})</span>
                </span>
                <Button
                  size="sm"
                  onclick={() => unlinkOidc(id.provider, id.subject)}
                >
                  {m.unlink()}
                </Button>
              </li>
            {/each}
          </ul>
        {/if}

        {#if config.oidcProviders.length > 0}
          <div class="row">
            {#each config.oidcProviders as provider (provider.id)}
              <!-- eslint-disable svelte/no-navigation-without-resolve -->
              <a
                class="oidc-link"
                href={oidcUrl(
                  "/auth/link",
                  provider.id,
                  appLink(appBaseUrl(), "/login", { manage: "1" }),
                )}
              >
                {m.linkProvider({ name: provider.name })}
              </a>
              <!-- eslint-enable svelte/no-navigation-without-resolve -->
            {/each}
          </div>
        {/if}

        <form class="stack" onsubmit={linkLocal}>
          <h3>
            {config.user.localUsername
              ? m.changeLocalPassword()
              : m.addLocalUsernameAndPassword()}
          </h3>
          <div class="row">
            <input
              type="text"
              placeholder={m.username()}
              bind:value={localUsername}
              required
            />
            <input
              type="password"
              placeholder={m.newPasswordPlaceholder()}
              minlength="8"
              bind:value={localPassword}
              required
            />
            <Button type="submit">{m.save()}</Button>
          </div>
        </form>
      </div>
    </section>

    <section class="card">
      <h2>{m.personalAccessTokensTitle()}</h2>
      <p class="muted">
        {m.personalAccessTokensDescription()}
      </p>

      {#if createdPatToken}
        <div class="token-reveal">
          <p>
            <strong>{m.copyTokenNow()}</strong>
            {m.tokenNotShownAgain()}
          </p>
          <code>{createdPatToken}</code>
        </div>
      {/if}

      <form class="row" onsubmit={createPat}>
        <input
          type="text"
          placeholder={m.tokenLabelPlaceholder()}
          bind:value={patLabel}
          required
        />
        <select bind:value={patExpiresDays}>
          <option value="30">{m.thirtyDays()}</option>
          <option value="90">{m.ninetyDays()}</option>
          <option value="365">{m.oneYear()}</option>
          <option value="0">{m.noExpiry()}</option>
        </select>
        <Button type="submit" variant="primary">{m.createToken()}</Button>
      </form>

      {#if pats.length > 0}
        <ul class="item-list">
          {#each pats as pat (pat.id)}
            <li>
              <div>
                <strong>{pat.label}</strong>
                <code>{pat.prefix}…</code>
                {#if pat.expiresAt}
                  <span class="muted">
                    {m.expiresOn({
                      date: formatDate(pat.expiresAt),
                    })}
                  </span>
                {/if}
              </div>
              <Button
                size="sm"
                variant="danger"
                onclick={() => revokePat(pat.id)}
              >
                {m.revoke()}
              </Button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="muted">{m.noActiveTokens()}</p>
      {/if}
    </section>
  {/if}
</div>

<style>
  .account-page {
    max-width: 44rem;
    margin: 1.5rem auto;
    padding: 0 1rem 3rem;
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }
  .card {
    background: var(--surface, #fff);
    border: 1px solid var(--border, #e2e8f0);
    border-radius: 0.75rem;
    padding: 1.25rem;
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
  }
  .card-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  input,
  select {
    padding: 0.5rem 0.65rem;
    border: 1px solid var(--border, #cbd5e1);
    border-radius: 0.45rem;
    font: inherit;
  }
  .oidc-link {
    display: inline-flex;
    align-items: center;
    padding: 0.5rem 0.85rem;
    border: 1px solid var(--border, #cbd5e1);
    border-radius: 0.45rem;
    text-decoration: none;
    color: inherit;
    font-weight: 500;
  }
  .item-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .item-list li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 0;
    border-top: 1px solid var(--border, #e2e8f0);
  }
  .token-reveal {
    padding: 0.75rem;
    background: #fef9c3;
    border: 1px solid #fde047;
    border-radius: 0.5rem;
    word-break: break-all;
  }
  .status {
    padding: 0.65rem 0.9rem;
    border-radius: 0.5rem;
    margin: 0;
  }
  .status.error {
    background: #fee2e2;
    color: #991b1b;
  }
  .status.notice {
    background: #dcfce7;
    color: #166534;
  }
  .muted {
    color: var(--muted, #64748b);
    font-size: 0.9rem;
    margin: 0;
  }
</style>
