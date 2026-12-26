<script lang="ts">
  import { getContext, onMount } from "svelte";
  import { APP_HEADER_CONTEXT, type AppHeaderContext } from "#lib/app-header";
  import { loadApiConfig, notifyAuthChanged, type ApiConfig } from "#lib/api";
  import Button from "#lib/ui/Button.svelte";

  type Flow = "invite" | "pass" | "client" | "invalid";

  let flow = $state<Flow>("invalid");
  let secret = $state("");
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
    { id: string; code: string; label: string; kind?: string } | undefined
  >(undefined);

  function parseHash(): { flow: Flow; secret: string } {
    const raw = window.location.hash.replace(/^#/u, "");
    const params = new URLSearchParams(raw);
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
      message = "This guest pass is invalid, paused, or expired.";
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
    const displayParam = new URLSearchParams(window.location.search).get(
      "display",
    );
    if (sessionGrant) {
      const room = encodeURIComponent(
        sessionGrant.scope.slice("session:".length),
      );
      destination =
        displayParam === "projector"
          ? `/projector?room=${room}`
          : `/session/${room}`;
    } else if (libGrant) {
      destination = "/";
    } else {
      destination = "/";
    }
    status = "done";
    message = "Guest pass activated.";
  }

  async function redeemClient(pairSecret: string) {
    const res = await fetch("/api/auth/clients/pair/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: pairSecret }),
    });
    if (!res.ok) {
      status = "error";
      message = "This pairing link is invalid, expired, or already used.";
      return;
    }
    notifyAuthChanged();
    const data = (await res.json()) as {
      client: { id: string; code: string; label: string; kind?: string };
    };
    pairedClient = data.client;
    destination = data.client.kind === "display" ? "/display" : "/";
    status = "done";
    message = `Paired as ${data.client.label} (${data.client.code}).`;
  }

  async function redeemInviteForSignedInUser(invSecret: string) {
    const res = await fetch("/api/auth/invites/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: invSecret }),
    });
    if (!res.ok) {
      status = "error";
      message = "This invite link is invalid, expired, or already used.";
      return;
    }
    notifyAuthChanged();
    destination = "/";
    status = "done";
    message = "Access granted to your account.";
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
            error?: string;
          };
          message = data.error || "Could not create account with this invite.";
          return;
        }
        notifyAuthChanged();
        status = "done";
        message = "Account created and access granted.";
        destination = "/";
      } else {
        const loginRes = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: username.trim(), password }),
        });
        if (!loginRes.ok) {
          message = "Invalid username or password.";
          return;
        }
        notifyAuthChanged();
        await redeemInviteForSignedInUser(secret);
      }
    } finally {
      submitting = false;
    }
  }

  onMount(async () => {
    const parsed = parseHash();
    flow = parsed.flow;
    secret = parsed.secret;
    if (flow === "invalid") {
      status = "error";
      message = "Missing or invalid access link.";
      return;
    }
    try {
      config = await loadApiConfig();
    } catch {
      // continue
    }
    if (flow === "pass") {
      await redeemPass(secret);
    } else if (flow === "client") {
      await redeemClient(secret);
    } else if (flow === "invite") {
      if (config?.user) {
        await redeemInviteForSignedInUser(secret);
      } else {
        status = "ready";
      }
    }
  });
  const appHeader = getContext<AppHeaderContext>(APP_HEADER_CONTEXT);

  $effect(() => {
    appHeader.setTitle("Join Musicociel");
    return () => appHeader.setTitle();
  });
</script>

<svelte:head>
  <title>Join — Musicociel</title>
</svelte:head>

<div class="join-page">
  {#if status === "loading"}
    <section class="card">
      <p>Checking access link…</p>
    </section>
  {:else if status === "error"}
    <section class="card error">
      <h2>Link unavailable</h2>
      <p>{message}</p>
      <a class="action-link" href="/">Back to home</a>
    </section>
  {:else if status === "done"}
    <section class="card success">
      <h2>Ready</h2>
      <p>{message}</p>
      {#if pairedClient}
        <p class="muted">
          Verification code: <strong>{pairedClient.code}</strong>
        </p>
      {/if}
      <a class="action-link" href={destination}>Continue</a>
    </section>
  {:else if flow === "invite"}
    <section class="card">
      <h2>
        {config?.needsBootstrap
          ? "Create admin account"
          : "Accept account invite"}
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
          Create account
        </Button>
        <Button
          size="sm"
          variant={mode === "login" ? "primary" : "ghost"}
          onclick={() => (mode = "login")}
        >
          Sign in to existing
        </Button>
      </div>

      <form class="stack" onsubmit={submitInviteForm}>
        <label class="field">
          <span>Username</span>
          <input
            type="text"
            bind:value={username}
            autocomplete="username"
            required
          />
        </label>
        {#if mode === "signup"}
          <label class="field">
            <span>Display name</span>
            <input
              type="text"
              bind:value={displayName}
              placeholder="Optional"
            />
          </label>
        {/if}
        <label class="field">
          <span>Password</span>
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
            ? "Working…"
            : mode === "signup"
              ? config?.needsBootstrap
                ? "Create admin account"
                : "Create account & join"
              : "Sign in & join"}
        </Button>
      </form>

      {#if config && config.oidcProviders.length > 0}
        <hr />
        <div class="row">
          {#each config.oidcProviders as provider (provider.id)}
            <a
              class="oidc-link"
              href={`/auth/login?provider=${encodeURIComponent(provider.id)}&returnTo=${encodeURIComponent(`/join#i=${secret}`)}`}
            >
              Continue with {provider.name}
            </a>
          {/each}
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
