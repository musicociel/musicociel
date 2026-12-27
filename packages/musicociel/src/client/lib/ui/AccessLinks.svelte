<script lang="ts">
  import QRCode from "qrcode";
  import { onMount } from "svelte";
  import { apiErrorMessage } from "../api-errors.js";
  import { formatDateTime } from "../format-date.js";
  import * as m from "../paraglide/messages.js";
  import Badge from "./Badge.svelte";
  import Button from "./Button.svelte";
  import { rightLabel } from "../rights-labels.js";

  interface PassLinkItem {
    id: string;
    label?: string;
    secret?: string;
    grants: Array<{ scope: string; roles: string[] }>;
    expires: string;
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
  let displayedPassId = $state<string | undefined>(undefined);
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
    qrDataUrl = "";
    try {
      qrDataUrl = await QRCode.toDataURL(url, { width: 220, margin: 1 });
    } catch {
      qrDataUrl = "";
    }
  }

  function clearDisplayedQr() {
    displayedPassId = undefined;
    createdUrl = "";
    qrDataUrl = "";
    copied = false;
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
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: unknown;
        };
        error = apiErrorMessage(data.error, () => m.guestPassesLoadFailed());
        return;
      }
      const data = (await res.json()) as { passes: PassLinkItem[] };
      passes = (data.passes ?? []).filter((p) =>
        p.grants.some((g) => g.scope === scope),
      );
    } catch {
      error = m.guestPassesLoadFailed();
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
        label:
          label.trim() || (isSession ? m.sessionGuest() : m.libraryGuest()),
        grants: [{ scope, roles: [role] }],
        expiresInMinutes: Number(durationMinutes) || 1440,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      error = apiErrorMessage(data.error, () => m.guestPassCreateFailed());
      return;
    }
    const data = (await res.json()) as {
      pass: PassLinkItem & { secret: string };
    };
    label = "";
    const url = `${baseOrigin()}/join#p=${encodeURIComponent(data.pass.secret)}`;
    displayedPassId = data.pass.id;
    await renderQr(url);
    await loadPasses();
  }

  async function togglePause(pass: PassLinkItem) {
    const response = await fetch(
      `/api/auth/passes/${encodeURIComponent(pass.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disabled: !pass.disabled }),
      },
    );
    if (response.ok && !pass.disabled && displayedPassId === pass.id)
      clearDisplayedQr();
    await loadPasses();
  }

  async function removePass(pass: PassLinkItem) {
    const response = await fetch(
      `/api/auth/passes/${encodeURIComponent(pass.id)}`,
      {
        method: "DELETE",
      },
    );
    if (response.ok && displayedPassId === pass.id) clearDisplayedQr();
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
    <h3 class="text-sm font-semibold">{m.temporaryGuestQr()}</h3>
    <p class="text-xs text-neutral-500">
      {m.guestQrDescription()}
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
        placeholder={m.optionalLabel()}
        bind:value={label}
        class="min-h-9 min-w-0 flex-1 rounded-lg border border-neutral-200 px-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
      />
      {#if isSession}
        <select
          aria-label={m.guestRole()}
          bind:value={selectedRole}
          class="min-h-9 rounded-lg border border-neutral-200 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        >
          <option value="follower">{rightLabel("follower", scope)}</option>
          <option value="operator">{rightLabel("operator", scope)}</option>
        </select>
      {/if}
      <select
        aria-label={m.passDuration()}
        bind:value={durationMinutes}
        class="min-h-9 rounded-lg border border-neutral-200 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
      >
        <option value="1440">{m.twentyFourHours()}</option>
        <option value="10080">{m.sevenDays()}</option>
        <option value="43200">{m.thirtyDays()}</option>
      </select>
      <Button type="submit" size="sm" variant="primary">
        {m.createGuestQr()}
      </Button>
    </form>
  {/if}

  {#if createdUrl}
    <div
      class="grid justify-items-center gap-2 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800"
    >
      {#if qrDataUrl}
        <img
          src={qrDataUrl}
          alt={m.guestPassQrAlt()}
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
          {copied ? m.copied() : m.copy()}
        </Button>
      </div>
    </div>
  {/if}

  {#if loading}
    <p class="text-xs text-neutral-500">{m.loadingGuestPasses()}</p>
  {:else if passes.length > 0}
    <ul class="grid gap-2">
      {#each passes as pass (pass.id)}
        <li
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
        >
          <div class="grid gap-0.5">
            <div class="flex items-center gap-2">
              <span class="font-medium">{pass.label || m.guestPass()}</span>
              {#if pass.disabled}
                <Badge>{m.paused()}</Badge>
              {/if}
            </div>
            <span class="text-xs text-neutral-500">
              {m.guestPassRolesExpires({
                roles: pass.grants
                  .flatMap((g) => g.roles.map((r) => rightLabel(r, g.scope)))
                  .join(", "),
                date: formatDateTime(pass.expires),
              })}
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <Button size="sm" onclick={() => togglePause(pass)}>
              {pass.disabled ? m.resume() : m.pause()}
            </Button>
            <Button size="sm" variant="danger" onclick={() => removePass(pass)}>
              {m.delete()}
            </Button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>
