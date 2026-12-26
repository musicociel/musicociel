<script lang="ts">
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import {
    canSignIn,
    ensureDevice,
    loadApiConfig,
    updateCurrentDevice,
    type ApiConfig,
    type DeviceIdentity,
  } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";
  import Button from "#lib/ui/Button.svelte";

  const PENDING_JOIN_KEY = "musicociel.pendingJoinSecret";

  interface LinkPreview {
    label: string;
    target: "any" | "user" | "device";
    grants: Array<{ scope: string; rights: string[] }>;
    groups: Array<{ id: string; name: string }>;
    disabled: boolean;
    reconnect: boolean;
    requiresSignIn: boolean;
    allowLocalSignup: boolean;
  }

  let joinState = $state<"joining" | "choose" | "success" | "error">("joining");
  let errorMessage = $state("");
  let successMessage = $state("");
  let targetPath = $state("/");
  let redirectTimer: number | undefined;
  let secret = $state<string | undefined>(undefined);
  let displayParam = $state<string | null>(null);
  let preview = $state<LinkPreview | undefined>(undefined);
  let apiConfig = $state<ApiConfig | undefined>(undefined);
  let redeeming = $state(false);

  function continueToTarget() {
    if (redirectTimer !== undefined) window.clearTimeout(redirectTimer);
    void goto(targetPath);
  }

  function goToLogin(mode: "login" | "signup" = "login") {
    if (secret) window.sessionStorage.setItem(PENDING_JOIN_KEY, secret);
    const returnTo = displayParam
      ? `/join?display=${encodeURIComponent(displayParam)}`
      : "/join";
    const query = [
      `returnTo=${encodeURIComponent(returnTo)}`,
      ...(mode === "signup" ? ["mode=signup"] : []),
      ...(preview?.allowLocalSignup ? ["invite=1"] : []),
    ].join("&");
    void goto(`/login?${query}`);
  }

  async function doRedeem(requestedTarget?: "device" | "user") {
    if (!secret) return;
    redeeming = true;
    joinState = "joining";
    try {
      await ensureDevice();
      const response = await fetch("/api/auth/links/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret,
          ...(requestedTarget ? { target: requestedTarget } : {}),
        }),
      });
      window.sessionStorage.removeItem(PENDING_JOIN_KEY);
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        if (body.error === "link_disabled")
          errorMessage = m.linkDisabledError();
        else if (body.error === "sign_in_required")
          errorMessage = m.signInRequiredError();
        else errorMessage = m.invalidJoinLink();
        joinState = "error";
        return;
      }
      const result = (await response.json()) as {
        grants: { scope: string }[];
        groups?: string[];
        reconnected?: boolean;
        device?: DeviceIdentity;
        token?: string;
      };
      if (result.reconnected && result.device) {
        updateCurrentDevice(result.device, result.token);
        successMessage = m.displayReconnected();
        targetPath =
          displayParam === "obs"
            ? "/display?mode=obs"
            : "/display?mode=projector";
        joinState = "success";
        redirectTimer = window.setTimeout(continueToTarget, 1800);
        return;
      }
      if (!result.grants.length && !result.groups?.length) {
        errorMessage = m.invalidJoinLink();
        joinState = "error";
        return;
      }
      const sessionGrant = result.grants.find((grant) =>
        grant.scope.startsWith("session:"),
      );
      if (sessionGrant) {
        const room = sessionGrant.scope.slice("session:".length);
        targetPath =
          displayParam === "obs"
            ? `/obs?room=${encodeURIComponent(room)}`
            : `/session/${encodeURIComponent(room)}${
                displayParam === "projector" ? "?display=projector" : ""
              }`;
      } else {
        targetPath =
          displayParam === "obs"
            ? "/display?mode=obs"
            : displayParam === "projector"
              ? "/display?mode=projector"
              : "/";
      }
      successMessage = m.joinSuccess();
      joinState = "success";
      redirectTimer = window.setTimeout(continueToTarget, 1800);
    } catch {
      errorMessage = m.invalidJoinLink();
      joinState = "error";
    } finally {
      redeeming = false;
    }
  }

  async function initJoin() {
    const url = new URL(location.href);
    const hashSecret = new URLSearchParams(url.hash.slice(1)).get("s");
    displayParam = url.searchParams.get("display");
    if (hashSecret) {
      window.history.replaceState(
        window.history.state,
        "",
        `${url.pathname}${url.search}`,
      );
    }
    const storedSecret = window.sessionStorage.getItem(PENDING_JOIN_KEY);
    const resolvedSecret = hashSecret || storedSecret || undefined;
    secret = resolvedSecret;
    if (!resolvedSecret) {
      errorMessage = m.invalidJoinLink();
      joinState = "error";
      return;
    }
    try {
      await ensureDevice();
      const [config, previewRes] = await Promise.all([
        loadApiConfig().catch(() => undefined),
        fetch("/api/auth/links/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret: resolvedSecret }),
        }),
      ]);
      apiConfig = config;
      if (!previewRes.ok) {
        window.sessionStorage.removeItem(PENDING_JOIN_KEY);
        errorMessage = m.invalidJoinLink();
        joinState = "error";
        return;
      }
      const linkPreview = (await previewRes.json()) as LinkPreview;
      preview = linkPreview;
      if (linkPreview.disabled) {
        window.sessionStorage.removeItem(PENDING_JOIN_KEY);
        errorMessage = m.linkDisabledError();
        joinState = "error";
        return;
      }
      const signInPossible =
        canSignIn(config?.auth) || linkPreview.allowLocalSignup;

      // Returning from login with a pending secret: redeem straight to the signed-in account.
      if (
        !hashSecret &&
        storedSecret &&
        config?.user &&
        linkPreview.target !== "device"
      ) {
        await doRedeem("user");
        return;
      }

      // Device-only, reconnect, or no accounts/OIDC available: redeem straight to device.
      if (
        linkPreview.reconnect ||
        linkPreview.target === "device" ||
        (!signInPossible && !config?.user)
      ) {
        await doRedeem("device");
        return;
      }

      // User-targeted link while already signed in: redeem straight to account.
      if (linkPreview.target === "user" && config?.user) {
        await doRedeem("user");
        return;
      }

      // Otherwise present the clear device-vs-account / sign-in choice.
      joinState = "choose";
    } catch {
      errorMessage = m.invalidJoinLink();
      joinState = "error";
    }
  }

  onMount(() => {
    void initJoin();
    return () => {
      if (redirectTimer !== undefined) window.clearTimeout(redirectTimer);
    };
  });
</script>

<svelte:head>
  <title>{m.joinSession()} · {m.appName()}</title>
</svelte:head>

<div
  class="mx-auto grid min-h-full w-full max-w-md content-center gap-4 px-3 py-6"
>
  <div class="grid min-h-40 content-center">
    {#if joinState === "joining"}
      <p class="text-center text-sm text-neutral-600 dark:text-neutral-300">
        {m.joining()}
      </p>
    {:else if joinState === "choose" && preview}
      <div
        class="grid gap-4 rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
      >
        <h1 class="text-lg font-bold text-neutral-900 dark:text-neutral-100">
          {preview.label}
        </h1>
        {#if apiConfig?.user}
          <div class="grid gap-2">
            <Button disabled={redeeming} onclick={() => void doRedeem("user")}>
              {m.addToMyAccount()} ({apiConfig.user.name})
            </Button>
            {#if preview.target === "any"}
              <Button
                variant="secondary"
                disabled={redeeming}
                onclick={() => void doRedeem("device")}
              >
                {m.thisDeviceOnly()}
              </Button>
            {/if}
          </div>
        {:else if preview.target === "user"}
          <p class="text-sm text-neutral-600 dark:text-neutral-300">
            {m.signInRequiredError()}
          </p>
          <div class="grid gap-2">
            <Button onclick={() => goToLogin("login")}>{m.signIn()}</Button>
            {#if preview.allowLocalSignup || apiConfig?.auth?.allowLocalSignup}
              <Button variant="secondary" onclick={() => goToLogin("signup")}>
                {m.signUp()}
              </Button>
            {/if}
          </div>
        {:else}
          <div class="grid gap-2">
            <Button onclick={() => goToLogin("login")}>
              {m.signInAndAddToAccount()}
            </Button>
            {#if preview.allowLocalSignup || apiConfig?.auth?.allowLocalSignup}
              <Button variant="secondary" onclick={() => goToLogin("signup")}>
                {m.signUp()}
              </Button>
            {/if}
            <Button
              variant="secondary"
              disabled={redeeming}
              onclick={() => void doRedeem("device")}
            >
              {m.continueOnDevice()}
            </Button>
          </div>
        {/if}
      </div>
    {:else if joinState === "success"}
      <section
        class="grid justify-items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center dark:border-emerald-900 dark:bg-emerald-950"
      >
        <h1
          class="text-lg font-semibold text-emerald-950 dark:text-emerald-100"
        >
          {successMessage || m.joinSuccess()}
        </h1>
        <p class="text-sm text-emerald-900 dark:text-emerald-200" role="status">
          {m.joining()}…
        </p>
        <Button onclick={continueToTarget}>{m.continue()}</Button>
      </section>
    {:else}
      <section
        class="grid justify-items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-5 text-center dark:border-red-900 dark:bg-red-950"
      >
        <h1 class="text-lg font-semibold text-red-900 dark:text-red-100">
          {m.joinError()}
        </h1>
        <p class="text-sm text-red-800 dark:text-red-200" role="alert">
          {errorMessage || m.invalidJoinLink()}
        </p>
        <a
          href="/"
          class="min-h-10 rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800"
        >
          {m.goHome()}
        </a>
      </section>
    {/if}
  </div>
</div>
