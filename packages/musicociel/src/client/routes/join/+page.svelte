<script lang="ts">
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import { ensureDevice } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";

  let joinState = $state<"joining" | "success" | "error">("joining");
  let targetPath = $state("/");
  let redirectTimer: number | undefined;

  function continueToTarget() {
    if (redirectTimer !== undefined) window.clearTimeout(redirectTimer);
    void goto(targetPath);
  }

  async function redeem() {
    const url = new URL(location.href);
    const secret = new URLSearchParams(url.hash.slice(1)).get("s");
    const display = url.searchParams.get("display");
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}`,
    );
    if (!secret) {
      joinState = "error";
      return;
    }
    try {
      await ensureDevice();
      const response = await fetch("/api/auth/links/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret }),
      });
      if (!response.ok) throw new Error(m.invalidJoinLink());
      const result = (await response.json()) as {
        grants: { scope: string }[];
      };
      if (!result.grants.length) throw new Error(m.invalidJoinLink());
      const sessionGrant = result.grants.find((grant) =>
        grant.scope.startsWith("session:"),
      );
      if (sessionGrant) {
        const room = sessionGrant.scope.slice("session:".length);
        targetPath =
          display === "obs"
            ? `/obs?room=${encodeURIComponent(room)}`
            : `/session/${encodeURIComponent(room)}${
                display === "projector" ? "?display=projector" : ""
              }`;
      } else {
        targetPath =
          display === "obs"
            ? "/display?mode=obs"
            : display === "projector"
              ? "/display?mode=projector"
              : "/";
      }
      joinState = "success";
      redirectTimer = window.setTimeout(continueToTarget, 1800);
    } catch {
      joinState = "error";
    }
  }

  onMount(() => {
    void redeem();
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
      <p
        class="text-center text-sm text-neutral-600 dark:text-neutral-300"
        role="status"
      >
        {m.joining()}…
      </p>
    {:else if joinState === "success"}
      <section
        class="grid justify-items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center dark:border-emerald-900 dark:bg-emerald-950"
      >
        <h1
          class="text-lg font-semibold text-emerald-950 dark:text-emerald-100"
        >
          {m.joinSuccess()}
        </h1>
        <p class="text-sm text-emerald-900 dark:text-emerald-200" role="status">
          {m.joining()}…
        </p>
      </section>
    {:else}
      <section
        class="grid justify-items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-5 text-center dark:border-red-900 dark:bg-red-950"
      >
        <h1 class="text-lg font-semibold text-red-900 dark:text-red-100">
          {m.joinError()}
        </h1>
        <p class="text-sm text-red-800 dark:text-red-200" role="alert">
          {m.invalidJoinLink()}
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
