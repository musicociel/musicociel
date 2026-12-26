<script lang="ts">
  import QRCode from "qrcode";
  import { onMount } from "svelte";
  import Badge from "./Badge.svelte";
  import Button from "./Button.svelte";
  import { rightLabel } from "../rights-labels.js";

  interface PassLinkItem {
    id: string;
    label?: string;
    secret?: string;
    grants: Array<{ scope: string; roles: string[] }>;
    expiresAt: string;
    disabled?: boolean;
  }

  interface Props {
    scope: string;
    serverBaseUrl?: string;
    active?: boolean;
    ended?: boolean;
    refreshVersion?: number;
  }

  let {
    scope,
    serverBaseUrl = "",
    active = true,
    ended = false,
    refreshVersion = 0,
  }: Props = $props();

  let passes = $state<PassLinkItem[]>([]);
  let loading = $state(false);
  let error = $state("");
  let label = $state("");
  let durationMinutes = $state("1440"); // 24h default
  let selectedRole = $state("");
  let createdUrl = $state("");
  let qrDataUrl = $state("");
  let copied = $state(false);

  const isSession = $derived(scope.startsWith("session:"));
  const allowedRoles = $derived(
    isSession ? ["follower", "operator"] : ["viewer"],
  );
  const activeRole = $derived(
    allowedRoles.includes(selectedRole) ? selectedRole : allowedRoles[0]!,
  );

  function baseOrigin(): string {
    if (serverBaseUrl) return serverBaseUrl.replace(/\/+$/u, "");
    return typeof window !== "undefined" ? window.location.origin : "";
  }

  async function renderQr(url: string) {
    createdUrl = url;
    try {
      qrDataUrl = await QRCode.toDataURL(url, { width: 220, margin: 1 });
    } catch {
      qrDataUrl = "";
    }
  }

  async function loadPasses() {
    if (!active || ended) return;
    loading = true;
    error = "";
    try {
      const res = await fetch(
        `/api/auth/passes?scope=${encodeURIComponent(scope)}`,
        { cache: "no-store" },
      );
      if (res.ok) {
        const data = (await res.json()) as { passes: PassLinkItem[] };
        passes = (data.passes ?? []).filter((p) =>
          p.grants.some((g) => g.scope === scope),
        );
      }
    } catch {
      error = "Could not load guest passes.";
    } finally {
      loading = false;
    }
  }

  async function createPass(event: Event) {
    event.preventDefault();
    error = "";
    const role = activeRole;
    const res = await fetch("/api/auth/passes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: label.trim() || (isSession ? "Session Guest" : "Library Guest"),
        grants: [{ scope, roles: [role] }],
        expiresInMinutes: Number(durationMinutes) || 1440,
      }),
    });
    if (!res.ok) {
      error = "Could not create guest pass.";
      return;
    }
    const data = (await res.json()) as {
      pass: PassLinkItem & { secret: string };
    };
    label = "";
    const url = `${baseOrigin()}/join#p=${encodeURIComponent(data.pass.secret)}`;
    await renderQr(url);
    await loadPasses();
  }

  async function togglePause(pass: PassLinkItem) {
    await fetch(`/api/auth/passes/${encodeURIComponent(pass.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ disabled: !pass.disabled }),
    });
    await loadPasses();
  }

  async function removePass(pass: PassLinkItem) {
    await fetch(`/api/auth/passes/${encodeURIComponent(pass.id)}`, {
      method: "DELETE",
    });
    await loadPasses();
  }

  async function copyUrl() {
    if (!createdUrl) return;
    await navigator.clipboard?.writeText(createdUrl);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  $effect(() => {
    void refreshVersion;
    if (active && !ended) void loadPasses();
  });

  onMount(() => {
    if (active && !ended) void loadPasses();
  });
</script>

<section
  class="grid min-w-0 gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
>
  <div>
    <h3 class="text-sm font-semibold">Temporary Guest QR</h3>
    <p class="text-xs text-neutral-500">
      Anyone who scans gets a temporary pass. Pausing or deleting revokes all
      active passes immediately.
    </p>
  </div>

  {#if error}
    <p class="text-xs text-red-600" role="alert">{error}</p>
  {/if}

  {#if !ended}
    <form
      class="flex min-w-0 flex-wrap items-center gap-2"
      onsubmit={createPass}
    >
      <input
        type="text"
        placeholder="Label (optional)"
        bind:value={label}
        class="min-h-9 min-w-0 flex-1 rounded-lg border border-neutral-200 px-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
      />
      {#if isSession}
        <select
          aria-label="Guest role"
          bind:value={selectedRole}
          class="min-h-9 rounded-lg border border-neutral-200 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        >
          <option value="follower">{rightLabel("follower", scope)}</option>
          <option value="operator">{rightLabel("operator", scope)}</option>
        </select>
      {/if}
      <select
        aria-label="Pass duration"
        bind:value={durationMinutes}
        class="min-h-9 rounded-lg border border-neutral-200 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
      >
        <option value="1440">24 hours</option>
        <option value="10080">7 days</option>
        <option value="43200">30 days</option>
      </select>
      <Button type="submit" size="sm" variant="primary">Create Guest QR</Button>
    </form>
  {/if}

  {#if createdUrl}
    <div
      class="grid justify-items-center gap-2 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800"
    >
      {#if qrDataUrl}
        <img
          src={qrDataUrl}
          alt="Guest pass QR code"
          class="h-44 w-44 max-w-full rounded"
        />
      {/if}
      <div class="flex w-full min-w-0 items-center gap-2">
        <input
          type="text"
          readonly
          value={createdUrl}
          class="min-h-8 min-w-0 flex-1 rounded border border-neutral-200 bg-white px-2 text-xs dark:border-neutral-700 dark:bg-neutral-900"
        />
        <Button size="sm" onclick={copyUrl}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  {/if}

  {#if loading}
    <p class="text-xs text-neutral-500">Loading passes…</p>
  {:else if passes.length > 0}
    <ul class="grid gap-2">
      {#each passes as pass (pass.id)}
        <li
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
        >
          <div class="grid gap-0.5">
            <div class="flex items-center gap-2">
              <span class="font-medium">{pass.label || "Guest pass"}</span>
              {#if pass.disabled}
                <Badge>Paused</Badge>
              {/if}
            </div>
            <span class="text-xs text-neutral-500">
              {pass.grants
                .flatMap((g) => g.roles.map((r) => rightLabel(r, g.scope)))
                .join(", ")} · expires
              {new Date(pass.expiresAt).toLocaleString()}
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <Button size="sm" onclick={() => togglePause(pass)}>
              {pass.disabled ? "Resume" : "Pause"}
            </Button>
            <Button size="sm" variant="danger" onclick={() => removePass(pass)}>
              Delete
            </Button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>
