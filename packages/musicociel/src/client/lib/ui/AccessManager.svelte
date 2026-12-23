<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig, type DeviceIdentity } from "#lib/api";
  import { isLoopbackHostname, usableServerUrls } from "#lib/session-links";
  import AccessLinks from "./AccessLinks.svelte";

  let apiConfig = $state<ApiConfig>();
  let devices = $state<DeviceIdentity[]>([]);
  let loading = $state(true);
  let error = $state("");
  let busyId = $state("");
  let tab = $state<"links" | "devices">("links");
  let serverBaseUrl = $state("");

  const canManage = $derived(
    Boolean(apiConfig?.superuser || apiConfig?.rights.server.includes("admin")),
  );
  const serverRights = $derived(
    apiConfig?.superuser
      ? ["admin", "edit", "createSessions"]
      : (apiConfig?.rights.server ?? []),
  );

  async function loadDevices() {
    if (!canManage) return;
    loading = true;
    error = "";
    try {
      const response = await fetch("/api/auth/devices", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Could not load devices");
      devices = (await response.json()) as DeviceIdentity[];
    } catch {
      error = m.error();
    } finally {
      loading = false;
    }
  }

  async function revoke(device: DeviceIdentity) {
    if (!canManage || busyId) return;
    if (!window.confirm(m.confirmRevokeDevice({ name: device.name }))) return;
    busyId = device.id;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/devices/${encodeURIComponent(device.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok && response.status !== 404)
        throw new Error("Could not revoke device");
      devices = devices.filter(({ id }) => id !== device.id);
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  onMount(() => {
    void (async () => {
      loading = true;
      try {
        apiConfig = await loadApiConfig();
        if (apiConfig.superuser || apiConfig.rights.server.includes("admin"))
          await loadDevices();
      } catch {
        error = m.error();
      } finally {
        loading = false;
      }
      try {
        const response = await fetch("/server.json", { cache: "no-store" });
        if (!response.ok) return;
        const info = (await response.json()) as { urls?: unknown };
        const urls = usableServerUrls(info.urls);
        serverBaseUrl =
          urls.find((url) => !isLoopbackHostname(new URL(url).hostname)) ??
          urls[0] ??
          location.origin;
      } catch {
        serverBaseUrl = location.origin;
      }
    })();
  });
</script>

<div
  class="mx-auto grid min-h-full w-full max-w-3xl content-start gap-4 px-3 py-3 md:px-4 md:py-4"
>
  {#if canManage}
    <div
      class="grid grid-cols-2 gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900"
      role="tablist"
      aria-label={m.access()}
    >
      <button
        type="button"
        role="tab"
        aria-selected={tab === "links"}
        id="access-links-button"
        aria-controls="access-links-tab"
        class={`min-h-10 rounded-md px-3 text-sm font-medium ${
          tab === "links"
            ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
            : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300"
        }`}
        onclick={() => (tab = "links")}
      >
        {m.links()}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === "devices"}
        id="access-devices-button"
        aria-controls="access-devices-tab"
        class={`min-h-10 rounded-md px-3 text-sm font-medium ${
          tab === "devices"
            ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
            : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300"
        }`}
        onclick={() => {
          tab = "devices";
          if (!devices.length) void loadDevices();
        }}
      >
        {m.devices()}
      </button>
    </div>
    {#if error}
      <p role="alert" class="text-sm text-red-700 dark:text-red-300">{error}</p>
    {/if}
    {#if tab === "links"}
      <div
        id="access-links-tab"
        role="tabpanel"
        aria-labelledby="access-links-button"
      >
        <AccessLinks
          scope="server"
          rights={serverRights}
          deviceId={apiConfig?.device?.id ?? ""}
          {serverBaseUrl}
          {canManage}
        />
      </div>
    {:else}
      <div
        id="access-devices-tab"
        role="tabpanel"
        aria-labelledby="access-devices-button"
      >
        {#if loading}
          <p
            role="status"
            class="text-sm text-neutral-600 dark:text-neutral-300"
          >
            {m.loading()}
          </p>
        {:else if devices.length}
          <ul class="grid gap-2">
            {#each devices as device (device.id)}
              <li
                class="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div class="min-w-0">
                  <p class="break-words text-sm font-semibold">
                    {device.name}
                  </p>
                  <p class="text-xs text-neutral-500 dark:text-neutral-400">
                    {new Intl.DateTimeFormat(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(new Date(device.created))}
                  </p>
                </div>
                <button
                  type="button"
                  class="min-h-10 shrink-0 rounded-lg border border-red-300 px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                  disabled={busyId === device.id}
                  onclick={() => void revoke(device)}
                >
                  {m.revoke()}
                </button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="text-sm text-neutral-600 dark:text-neutral-300">
            {m.noDevices()}
          </p>
        {/if}
      </div>
    {/if}
  {:else}
    <p class="text-sm text-neutral-600 dark:text-neutral-300">
      {m.accessLocalOnly()}
    </p>
  {/if}
</div>
