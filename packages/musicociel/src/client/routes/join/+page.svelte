<script module lang="ts">
  let lastProcessedHash: string | undefined;
  const lastProcessedHashKey = Symbol.for("musicociel.join.lastProcessedHash");
</script>

<script lang="ts">
  import Card from "#lib/ui/Card.svelte";
  import Field from "#lib/ui/Field.svelte";
  import { inputClass } from "#lib/ui/field-classes";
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

<div class="mx-auto my-8 grid max-w-xl gap-5 px-4">
  {#if status === "loading"}
    <Card>
      <p>{m.checkingAccessLink()}</p>
    </Card>
  {:else if status === "error"}
    <Card tone="danger">
      <h2>{m.linkUnavailable()}</h2>
      <p>{message}</p>
      <a
        class="font-semibold text-brand-700 underline dark:text-brand-300"
        href={resolve("/")}
      >
        {m.backToHome()}
      </a>
    </Card>
  {:else if status === "done"}
    <Card tone="success">
      <h2>{m.ready()}</h2>
      <p>{message}</p>
      {#if pairedClient}
        <p class="text-sm text-neutral-600 dark:text-neutral-400">
          {m.verificationCode()} <strong>{pairedClient.code}</strong>
        </p>
      {/if}
      <a
        class="font-semibold text-brand-700 underline dark:text-brand-300"
        href={destination === "/"
          ? resolve("/")
          : destination === "/display"
            ? resolve("/display")
            : resolve(destination.slice(1) as `session/${string}`)}
      >
        {m.continue()}
      </a>
    </Card>
  {:else if flow === "invite"}
    <Card>
      <h2>
        {config?.needsBootstrap
          ? m.createAdminAccount()
          : m.acceptAccountInvite()}
      </h2>
      {#if message}
        <p class="text-sm text-rose-700 dark:text-rose-300" role="alert">
          {message}
        </p>
      {/if}

      <div class="flex flex-wrap gap-2">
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

      <form class="grid gap-3" onsubmit={submitInviteForm}>
        <Field label={m.username()}>
          <input
            class={inputClass}
            type="text"
            bind:value={username}
            autocomplete="username"
            required
          />
        </Field>
        {#if mode === "signup"}
          <Field label={m.displayName()}>
            <input
              class={inputClass}
              type="text"
              bind:value={displayName}
              placeholder={m.optional()}
            />
          </Field>
        {/if}
        <Field label={m.password()}>
          <input
            class={inputClass}
            type="password"
            bind:value={password}
            minlength={mode === "signup" ? 8 : undefined}
            autocomplete={mode === "signup"
              ? "new-password"
              : "current-password"}
            required
          />
        </Field>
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
        <div class="flex flex-wrap items-center gap-2">
          <!-- eslint-disable svelte/no-navigation-without-resolve -->
          {#each config.oidcProviders as provider (provider.id)}
            <a
              class="inline-flex min-h-10 items-center rounded-lg border border-neutral-300 px-3 text-sm font-medium hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
              href={oidcLoginUrl(provider.id, joinReturnTo)}
            >
              {m.continueWithProvider({ name: provider.name })}
            </a>
          {/each}
          <!-- eslint-enable svelte/no-navigation-without-resolve -->
        </div>
      {/if}
    </Card>
  {/if}
</div>
