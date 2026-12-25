<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig, type DeviceIdentity } from "#lib/api";
  import { preferredServerUrl } from "#lib/session-links";
  import { impliedRights, rightsForScope } from "../../../protocol/rights.js";
  import { diffRights } from "../access-links.js";
  import { rightLabel, scopeLabel } from "../rights-labels.js";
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
    scopeNames: Record<string, string>;
    devices: VisibleDevice[];
  }

  let apiConfig = $state<ApiConfig>();
  let visibleDevices = $state<VisibleDevices>({
    scopes: [],
    scopeNames: {},
    devices: [],
  });
  let loading = $state(true);
  let error = $state("");
  let busyId = $state("");
  let expandedDeviceId = $state("");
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
      const [response, sessionsResponse] = await Promise.all([
        fetch("/api/auth/devices", { cache: "no-store" }),
        fetch("/api/sessions", { cache: "no-store" }),
      ]);
      if (!response.ok) throw new Error("Could not load devices");
      const devices = (await response.json()) as Omit<
        VisibleDevices,
        "scopeNames"
      >;
      const sessions = sessionsResponse.ok
        ? ((await sessionsResponse.json()) as Array<{
            id: string;
            title?: string;
          }>)
        : [];
      const managedScopes = new Set(devices.scopes);
      const scopeNames = Object.fromEntries(
        sessions
          .filter((session) => managedScopes.has(`session:${session.id}`))
          .map((session) => [
            `session:${session.id}`,
            session.title ?? session.id,
          ]),
      );
      visibleDevices = { ...devices, scopeNames };
      if (
        expandedDeviceId &&
        !devices.devices.some((device) => device.device.id === expandedDeviceId)
      )
        expandedDeviceId = "";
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
      if (expandedDeviceId === device.id) expandedDeviceId = "";
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  function disabledRights(
    device: VisibleDevice,
    grant: ManagedGrant,
  ): string[] {
    return rightsForScope(grant.scope).filter(
      (right) =>
        (device.device.id === apiConfig?.device?.id && right === "admin") ||
        (grant.protected && right === "admin" && grant.rights.includes(right)),
    );
  }

  function canEditGrant(device: VisibleDevice, grant: ManagedGrant): boolean {
    const locked = disabledRights(device, grant);
    return rightsForScope(grant.scope).some(
      (right) =>
        !locked.includes(right) &&
        !grant.rights.some((selected) =>
          impliedRights(grant.scope, selected).includes(right),
        ),
    );
  }

  function canEditDevice(device: VisibleDevice): boolean {
    return device.grants.some((grant) => canEditGrant(device, grant));
  }

  function primaryRight(grant: ManagedGrant): string | undefined {
    const priority = grant.scope.startsWith("session:")
      ? ["admin", "setSong", "setSlide", "editPlan", "listParticipants", "view"]
      : grant.scope.startsWith("library:")
        ? ["admin", "edit", "view"]
        : grant.scope.startsWith("display:")
          ? ["use"]
          : ["admin", "edit", "createSessions", "display"];
    return priority.find((right) => grant.rights.includes(right));
  }

  function deviceSummary(device: VisibleDevice): string {
    return device.grants
      .flatMap((grant) => {
        const right = primaryRight(grant);
        return right
          ? [
              `${scopeLabel(grant.scope, visibleDevices.scopeNames[grant.scope])}: ${rightLabel(right, grant.scope)}`,
            ]
          : [];
      })
      .join(" · ");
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
                class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 bg-white p-2 dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div class="flex min-w-0 items-center gap-2">
                  {#if canEditDevice(device)}
                    <button
                      type="button"
                      aria-expanded={expandedDeviceId === device.device.id}
                      aria-controls={expandedDeviceId === device.device.id
                        ? `device-${device.device.id}-grants`
                        : undefined}
                      class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md px-1 text-left hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-brand-700 dark:hover:bg-neutral-800"
                      onclick={() =>
                        (expandedDeviceId =
                          expandedDeviceId === device.device.id
                            ? ""
                            : device.device.id)}
                    >
                      <span class="grid min-w-0 gap-0.5">
                        <span class="flex min-w-0 flex-wrap items-center gap-2">
                          <span class="break-words text-sm font-semibold">
                            {device.device.name}
                          </span>
                          {#if device.device.id === apiConfig?.device?.id}
                            <span
                              class="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                            >
                              {m.thisDevice()}
                            </span>
                          {/if}
                        </span>
                        <span
                          title={deviceSummary(device)}
                          class="block min-w-0 truncate text-xs text-neutral-600 dark:text-neutral-300"
                        >
                          {deviceSummary(device)}
                        </span>
                      </span>
                      <span
                        aria-hidden="true"
                        class="shrink-0 text-sm font-semibold text-neutral-500"
                      >
                        {expandedDeviceId === device.device.id ? "−" : "+"}
                      </span>
                    </button>
                  {:else}
                    <div class="grid min-h-12 min-w-0 flex-1 gap-0.5 px-1">
                      <span class="flex min-w-0 flex-wrap items-center gap-2">
                        <span class="break-words text-sm font-semibold">
                          {device.device.name}
                        </span>
                        {#if device.device.id === apiConfig?.device?.id}
                          <span
                            class="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                          >
                            {m.thisDevice()}
                          </span>
                        {/if}
                      </span>
                      <span
                        title={deviceSummary(device)}
                        class="block min-w-0 truncate text-xs text-neutral-600 dark:text-neutral-300"
                      >
                        {deviceSummary(device)}
                      </span>
                    </div>
                  {/if}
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
                {#if expandedDeviceId === device.device.id && canEditDevice(device)}
                  <div
                    id={`device-${device.device.id}-grants`}
                    class="grid gap-2"
                  >
                    {#each device.grants as grant (grant.scope)}
                      <section
                        class="grid min-w-0 gap-1 border-t border-neutral-200 pt-2 dark:border-neutral-800"
                      >
                        <h3
                          class="text-xs font-semibold text-neutral-600 dark:text-neutral-300"
                        >
                          {scopeLabel(
                            grant.scope,
                            visibleDevices.scopeNames[grant.scope],
                          )}
                        </h3>
                        <RightsPicker
                          scope={grant.scope}
                          available={rightsForScope(grant.scope)}
                          value={grant.rights}
                          disabled={busyId ===
                            `${device.device.id}:${grant.scope}`}
                          disabledRights={disabledRights(device, grant)}
                          onchange={(next) =>
                            void updateGrant(device, grant, next)}
                        />
                      </section>
                    {/each}
                  </div>
                {/if}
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
