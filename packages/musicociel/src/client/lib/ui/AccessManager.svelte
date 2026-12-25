<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig, type DeviceIdentity } from "#lib/api";
  import { preferredServerUrl } from "#lib/session-links";
  import { rightsForScope } from "../../../protocol/rights.js";
  import { diffRights } from "../access-links.js";
  import { scopeLabel } from "../rights-labels.js";
  import AccessLinks from "./AccessLinks.svelte";
  import RightsPicker from "./RightsPicker.svelte";
  import StatusOverlay from "./StatusOverlay.svelte";

  interface ManagedGrant {
    scope: string;
    rights: string[];
    protected: boolean;
  }

  interface VisibleDevice {
    device: DeviceIdentity;
    grants: ManagedGrant[];
  }

  interface VisibleDevices {
    scopes: string[];
    devices: VisibleDevice[];
  }

  let apiConfig = $state<ApiConfig>();
  let visibleDevices = $state<VisibleDevices>({ scopes: [], devices: [] });
  let loading = $state(true);
  let error = $state("");
  let busyId = $state("");
  let tab = $state<"links" | "devices">("links");
  let serverBaseUrl = $state("");

  const canManage = $derived(Boolean(apiConfig?.canManageAccess));
  const canRevoke = $derived(
    Boolean(apiConfig?.superuser || apiConfig?.rights.server.includes("admin")),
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
      visibleDevices = (await response.json()) as VisibleDevices;
    } catch {
      error = m.error();
    } finally {
      loading = false;
    }
  }

  async function revoke({ device }: VisibleDevice) {
    if (!canRevoke || busyId) return;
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
      visibleDevices = {
        ...visibleDevices,
        devices: visibleDevices.devices.filter(
          (item) => item.device.id !== device.id,
        ),
      };
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  async function updateGrant(
    device: VisibleDevice,
    grant: ManagedGrant,
    nextRights: string[],
  ) {
    if (busyId) return;
    const changes = diffRights(grant.rights, nextRights);
    if (!changes.add.length && !changes.remove.length) return;
    const key = `${device.device.id}:${grant.scope}`;
    busyId = key;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/devices/${encodeURIComponent(device.device.id)}/grants`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope: grant.scope, ...changes }),
        },
      );
      if (!response.ok) throw new Error("Could not update device rights");
      await loadDevices();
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
        if (apiConfig.canManageAccess) await loadDevices();
      } catch {
        error = m.error();
      } finally {
        loading = false;
      }
      try {
        const response = await fetch("/server.json", { cache: "no-store" });
        if (!response.ok) return;
        const info = (await response.json()) as { urls?: unknown };
        serverBaseUrl = preferredServerUrl(info.urls, location.origin);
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
      {#if canManage}
        <button
          type="button"
          role="tab"
          aria-selected={tab === "links"}
          id="access-links-button"
          aria-controls="access-links-tab"
          class={`min-h-10 cursor-pointer rounded-md px-3 text-sm font-medium ${
            tab === "links"
              ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
              : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300"
          }`}
          onclick={() => (tab = "links")}
        >
          {m.links()}
        </button>
      {/if}
      {#if canManage}
        <button
          type="button"
          role="tab"
          aria-selected={tab === "devices"}
          id="access-devices-button"
          aria-controls="access-devices-tab"
          class={`min-h-10 cursor-pointer rounded-md px-3 text-sm font-medium ${
            tab === "devices"
              ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
              : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300"
          }`}
          onclick={() => {
            tab = "devices";
            if (!visibleDevices.devices.length) void loadDevices();
          }}
        >
          {m.devices()}
        </button>
      {/if}
    </div>
    {#if tab === "links" && canManage}
      <div
        id="access-links-tab"
        role="tabpanel"
        aria-labelledby="access-links-button"
        class="relative"
      >
        <StatusOverlay {error} />
        <AccessLinks {serverBaseUrl} />
      </div>
    {:else if tab === "devices" && canManage}
      <div
        id="access-devices-tab"
        role="tabpanel"
        aria-labelledby="access-devices-button"
        class="relative"
      >
        <StatusOverlay {loading} {error} />
        {#if visibleDevices.devices.length}
          <ul class="grid gap-2">
            {#each visibleDevices.devices as device (device.device.id)}
              <li
                class="grid min-w-0 gap-3 rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div class="flex min-w-0 items-center justify-between gap-3">
                  <div class="min-w-0">
                    <p class="break-words text-sm font-semibold">
                      {device.device.name}
                    </p>
                    <p class="text-xs text-neutral-500 dark:text-neutral-400">
                      {new Intl.DateTimeFormat(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      }).format(new Date(device.device.created))}
                    </p>
                  </div>
                  {#if canRevoke}
                    <button
                      type="button"
                      class="min-h-10 shrink-0 cursor-pointer rounded-lg border border-red-300 px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                      disabled={busyId === device.device.id}
                      onclick={() => void revoke(device)}
                    >
                      {m.revoke()}
                    </button>
                  {/if}
                </div>
                {#each device.grants as grant (grant.scope)}
                  <section
                    class="grid min-w-0 gap-1 border-t border-neutral-200 pt-2 dark:border-neutral-800"
                  >
                    <h3
                      class="text-xs font-semibold text-neutral-600 dark:text-neutral-300"
                    >
                      {scopeLabel(grant.scope)}
                    </h3>
                    <RightsPicker
                      scope={grant.scope}
                      available={rightsForScope(grant.scope)}
                      value={grant.rights}
                      disabled={busyId === `${device.device.id}:${grant.scope}`}
                      disabledRights={rightsForScope(grant.scope).filter(
                        (right) =>
                          (device.device.id === apiConfig?.device?.id &&
                            right === "admin") ||
                          (grant.protected &&
                            right === "admin" &&
                            grant.rights.includes(right)),
                      )}
                      onchange={(next) => void updateGrant(device, grant, next)}
                    />
                  </section>
                {/each}
              </li>
            {/each}
          </ul>
        {:else if !loading && !error}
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
