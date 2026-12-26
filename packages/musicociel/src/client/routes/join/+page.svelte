<script module lang="ts">
  let lastProcessedHash: string | undefined;
  const lastProcessedHashKey = Symbol.for("musicociel.join.lastProcessedHash");
</script>

<script lang="ts">
  import { safeSameOriginUrl } from "@musicociel/auth";
  import { resolve } from "$app/paths";
  import { getContext, onMount } from "svelte";
  import { APP_HEADER_CONTEXT, type AppHeaderContext } from "#lib/app-header";
  import { apiErrorMessage } from "#lib/api-errors";
  import {
    appBaseUrl,
    appLink,
    appLinkParams,
    loadApiConfig,
    notifyAuthChanged,
    type ApiConfig,
  } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";
  import Button from "#lib/ui/Button.svelte";

  type Flow = "invite" | "pass" | "client" | "invalid";

  let flow = $state<Flow>("invalid");
  let secret = $state("");
  const joinReturnTo = $derived.by(() => {
    const base = appBaseUrl();
    const target = appLink(base, "/join", { i: secret });
    return safeSameOriginUrl(target) ?? appLink(base, "/join");
  });

  function oidcLoginUrl(provider: string, returnTo: string): string {
    const url = new URL("auth/login", returnTo);
    url.searchParams.set("provider", provider);
    url.searchParams.set("returnTo", returnTo);
    return url.href;
  }
  let config = $state<ApiConfig | undefined>(undefined);
  let status = $state<"loading" | "ready" | "done" | "error">("loading");
  let message = $state("");
  let destination = $state("/");

  // Account creation / login state for invite flow
  let mode = $state<"signup" | "login">("signup");
  let username = $state("");
  let displayName = $state("");
  let password = $state("");
  let submitting = $state(false);

  // Paired client summary
  let pairedClient = $state<
    { id: string; code: string; label: string } | undefined
  >(undefined);

  function parseHash(): { flow: Flow; secret: string } {
    const params = appLinkParams(window.location.hash);
    const inv = params.get("i");
    if (inv) return { flow: "invite", secret: inv };
    const pass = params.get("p");
    if (pass) return { flow: "pass", secret: pass };
    const client = params.get("c");
    if (client) return { flow: "client", secret: client };
    return { flow: "invalid", secret: "" };
  }

  async function redeemPass(passSecret: string) {
    const res = await fetch("/api/auth/passes/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: passSecret }),
    });
    if (!res.ok) {
      status = "error";
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      message = apiErrorMessage(data.error, () => m.invalidGuestPass());
      return;
    }
    notifyAuthChanged();
    const data = (await res.json()) as {
      pass: { grants: Array<{ scope: string; roles: string[] }> };
    };
    const sessionGrant = data.pass.grants.find((g) =>
      g.scope.startsWith("session:"),
    );
    const libGrant = data.pass.grants.find((g) =>
      g.scope.startsWith("library:"),
    );
    if (sessionGrant) {
      const room = sessionGrant.scope.slice("session:".length);
      destination = `/session/${encodeURIComponent(room)}`;
    } else if (libGrant) {
      destination = "/";
    } else {
      destination = "/";
    }
    status = "done";
    message = m.guestPassActivated();
  }

  async function redeemClient(pairSecret: string) {
    const res = await fetch("/api/auth/clients/pair/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: pairSecret }),
    });
    if (!res.ok) {
      status = "error";
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      message = apiErrorMessage(data.error, () => m.invalidPairing());
      return;
    }
    notifyAuthChanged();
    const data = (await res.json()) as {
      client: { id: string; code: string; label: string };
    };
    pairedClient = data.client;
    let canShowSessions = false;
    try {
      const displayResponse = await fetch("/api/displays/me", {
        cache: "no-store",
      });
      if (displayResponse.ok) {
        const display = (await displayResponse.json()) as {
          display?: unknown;
        };
        canShowSessions = display.display === true;
      }
    } catch {
      canShowSessions = false;
    }
    destination = canShowSessions ? "/display" : "/";
    status = "done";
    message = m.pairedAs({
      label: data.client.label,
      code: data.client.code,
    });
  }

  async function redeemInviteForSignedInUser(invSecret: string) {
    const res = await fetch("/api/auth/invites/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: invSecret }),
    });
    if (!res.ok) {
      status = "error";
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      message = apiErrorMessage(data.error, () => m.invalidInvite());
      return;
    }
    notifyAuthChanged();
    destination = "/";
    status = "done";
    message = m.accessGranted();
  }

  async function submitInviteForm(event: Event) {
    event.preventDefault();
    submitting = true;
    message = "";
    try {
      if (mode === "signup") {
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: username.trim(),
            name: displayName.trim() || username.trim(),
            password,
            inviteSecret: secret,
          }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: unknown;
          };
          message = apiErrorMessage(data.error, () =>
            m.accountInviteCreateFailed(),
          );
          return;
        }
        notifyAuthChanged();
        status = "done";
        message = m.accountCreatedAndAccessGranted();
        destination = "/";
      } else {
        const loginRes = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: username.trim(), password }),
        });
        if (!loginRes.ok) {
          const data = (await loginRes.json().catch(() => ({}))) as {
            error?: unknown;
          };
          message = apiErrorMessage(data.error, () => m.invalidCredentials());
          return;
        }
        notifyAuthChanged();
        await redeemInviteForSignedInUser(secret);
      }
    } finally {
      submitting = false;
    }
  }

  let hashRequestId = 0;

  async function processHash() {
    const hash = window.location.hash;
    const windowState = window as unknown as Record<symbol, string | undefined>;
    if (
      hash === lastProcessedHash ||
      hash === windowState[lastProcessedHashKey]
    )
      return;
    lastProcessedHash = hash;
    windowState[lastProcessedHashKey] = hash;
    const requestId = ++hashRequestId;
    status = "loading";
    message = "";
    destination = "/";
    mode = "signup";
    username = "";
    displayName = "";
    password = "";
    submitting = false;
    pairedClient = undefined;
    config = undefined;
    const parsed = parseHash();
    flow = parsed.flow;
    secret = parsed.secret;
    if (flow === "invalid") {
      status = "error";
      message = m.invalidAccessLink();
      return;
    }
    try {
      config = await loadApiConfig();
    } catch {
      // continue
    }
    if (requestId !== hashRequestId) return;
    if (parsed.flow === "pass") {
      await redeemPass(parsed.secret);
    } else if (parsed.flow === "client") {
      await redeemClient(parsed.secret);
    } else if (parsed.flow === "invite") {
      if (config?.user) {
        await redeemInviteForSignedInUser(parsed.secret);
      } else {
        status = "ready";
      }
    }
  }

  onMount(() => {
    const handleHashChange = () => void processHash();
    void processHash();
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  });
  const appHeader = getContext<AppHeaderContext>(APP_HEADER_CONTEXT);

  $effect(() => {
    appHeader.setTitle(m.joinAppTitle());
    return () => appHeader.setTitle();
  });
</script>

<svelte:head>
  <title>{m.joinPageTitle()}</title>
</svelte:head>

<div class="join-page">
  {#if status === "loading"}
    <section class="card">
      <p>{m.checkingAccessLink()}</p>
    </section>
  {:else if status === "error"}
    <section class="card error">
      <h2>{m.linkUnavailable()}</h2>
      <p>{message}</p>
      <a class="action-link" href={resolve("/")}>{m.backToHome()}</a>
    </section>
  {:else if status === "done"}
    <section class="card success">
      <h2>{m.ready()}</h2>
      <p>{message}</p>
      {#if pairedClient}
        <p class="muted">
          {m.verificationCode()} <strong>{pairedClient.code}</strong>
        </p>
      {/if}
      <a
        class="action-link"
        href={destination === "/"
          ? resolve("/")
          : destination === "/display"
            ? resolve("/display")
            : resolve(destination.slice(1) as `session/${string}`)}
      >
        {m.continue()}
      </a>
    </section>
  {:else if flow === "invite"}
    <section class="card">
      <h2>
        {config?.needsBootstrap
          ? m.createAdminAccount()
          : m.acceptAccountInvite()}
      </h2>
      {#if message}
        <p class="error-text" role="alert">{message}</p>
      {/if}

      <div class="tabs">
        <Button
          size="sm"
          variant={mode === "signup" ? "primary" : "ghost"}
          onclick={() => (mode = "signup")}
        >
          {m.createAccount()}
        </Button>
        <Button
          size="sm"
          variant={mode === "login" ? "primary" : "ghost"}
          onclick={() => (mode = "login")}
        >
          {m.signInExisting()}
        </Button>
      </div>

      <form class="stack" onsubmit={submitInviteForm}>
        <label class="field">
          <span>{m.username()}</span>
          <input
            type="text"
            bind:value={username}
            autocomplete="username"
            required
          />
        </label>
        {#if mode === "signup"}
          <label class="field">
            <span>{m.displayName()}</span>
            <input
              type="text"
              bind:value={displayName}
              placeholder={m.optional()}
            />
          </label>
        {/if}
        <label class="field">
          <span>{m.password()}</span>
          <input
            type="password"
            bind:value={password}
            minlength={mode === "signup" ? 8 : undefined}
            autocomplete={mode === "signup"
              ? "new-password"
              : "current-password"}
            required
          />
        </label>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting
            ? m.working()
            : mode === "signup"
              ? config?.needsBootstrap
                ? m.createAdminAccount()
                : m.createAccountAndJoin()
              : m.signInAndJoin()}
        </Button>
      </form>

      {#if config && config.oidcProviders.length > 0}
        <hr />
        <div class="row">
          <!-- eslint-disable svelte/no-navigation-without-resolve -->
          {#each config.oidcProviders as provider (provider.id)}
            <a class="oidc-link" href={oidcLoginUrl(provider.id, joinReturnTo)}>
              {m.continueWithProvider({ name: provider.name })}
            </a>
          {/each}
          <!-- eslint-enable svelte/no-navigation-without-resolve -->
        </div>
      {/if}
    </section>
  {/if}
</div>

<style>
  .join-page {
    max-width: 34rem;
    margin: 2rem auto;
    padding: 0 1rem;
  }
  .card {
    background: var(--surface, #fff);
    border: 1px solid var(--border, #e2e8f0);
    border-radius: 0.75rem;
    padding: 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .card.error {
    border-color: #fca5a5;
  }
  .card.success {
    border-color: #86efac;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .tabs,
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  input {
    padding: 0.5rem 0.65rem;
    border: 1px solid var(--border, #cbd5e1);
    border-radius: 0.45rem;
    font: inherit;
  }
  .action-link,
  .oidc-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.55rem 1rem;
    border-radius: 0.45rem;
    border: 1px solid var(--border, #cbd5e1);
    text-decoration: none;
    color: inherit;
    font-weight: 500;
  }
  .error-text {
    color: #991b1b;
    margin: 0;
  }
  .muted {
    color: var(--muted, #64748b);
    margin: 0;
  }
</style>
