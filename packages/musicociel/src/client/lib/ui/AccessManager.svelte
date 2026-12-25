<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig, type DeviceIdentity } from "#lib/api";
  import { preferredServerUrl } from "#lib/session-links";
  import { diffRights } from "../access-links.js";
  import { loadScopeOptions, type ScopeOption } from "../access-scopes.js";
  import { rightLabel } from "../rights-labels.js";
  import AccessLinks from "./AccessLinks.svelte";
  import Button from "./Button.svelte";
  import GrantsEditor from "./GrantsEditor.svelte";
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

  interface GrantDraft {
    scope: string;
    rights: string[];
  }

  let apiConfig = $state<ApiConfig>();
  let visibleDevices = $state<VisibleDevice[]>([]);
  let scopeOptions = $state<ScopeOption[]>([]);
  let draftGrants = $state<GrantDraft[]>([]);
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

  function optionFor(scope: string): ScopeOption | undefined {
    return scopeOptions.find((option) => option.scope === scope);
  }

  function deviceGrantDrafts(device: VisibleDevice): GrantDraft[] {
    return device.grants
      .filter(
        (grant) =>
          grant.rights.length > 0 && optionFor(grant.scope) !== undefined,
      )
      .map(({ scope, rights }) => ({ scope, rights: [...rights] }));
  }

  async function loadDevices(): Promise<boolean> {
    if (!canManage || !apiConfig) return false;
    loading = true;
    error = "";
    try {
      const [response, nextScopeOptions] = await Promise.all([
        fetch("/api/auth/devices", { cache: "no-store" }),
        loadScopeOptions(apiConfig),
      ]);
      if (!response.ok) throw new Error("Could not load devices");
      const devices = (await response.json()) as { devices: VisibleDevice[] };
      scopeOptions = nextScopeOptions;
      visibleDevices = devices.devices;
      if (
        expandedDeviceId &&
        !visibleDevices.some((device) => device.device.id === expandedDeviceId)
      ) {
        expandedDeviceId = "";
        draftGrants = [];
      }
      return true;
    } catch {
      error = m.error();
      return false;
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
      visibleDevices = visibleDevices.filter(
        (item) => item.device.id !== device.id,
      );
      if (expandedDeviceId === device.id) cancelEdit();
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  function toggleExpanded(device: VisibleDevice) {
    if (busyId) return;
    if (expandedDeviceId === device.device.id) {
      cancelEdit();
      return;
    }
    expandedDeviceId = device.device.id;
    draftGrants = deviceGrantDrafts(device);
  }

  function cancelEdit() {
    expandedDeviceId = "";
    draftGrants = [];
  }

  function lockedRightsFor(device: VisibleDevice, scope: string): string[] {
    const grant = device.grants.find((item) => item.scope === scope);
    return device.device.id === apiConfig?.device?.id ||
      (grant?.protected && grant.rights.includes("admin"))
      ? ["admin"]
      : [];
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
        const option = optionFor(grant.scope);
        const right = primaryRight(grant);
        return right && option && grant.rights.length
          ? [`${option.label}: ${rightLabel(right, grant.scope)}`]
          : [];
      })
      .join(" · ");
  }

  function hasDraftChanges(device: VisibleDevice): boolean {
    const original = deviceGrantDrafts(device);
    const next = draftGrants.filter(
      (grant) => grant.rights.length > 0 && optionFor(grant.scope),
    );
    const scopes = new Set([
      ...original.map((grant) => grant.scope),
      ...next.map((grant) => grant.scope),
    ]);
    return [...scopes].some((scope) => {
      const changes = diffRights(
        original.find((grant) => grant.scope === scope)?.rights ?? [],
        next.find((grant) => grant.scope === scope)?.rights ?? [],
      );
      return changes.add.length > 0 || changes.remove.length > 0;
    });
  }

  async function saveGrants(device: VisibleDevice) {
    if (
      busyId ||
      expandedDeviceId !== device.device.id ||
      !hasDraftChanges(device)
    )
      return;
    const original = deviceGrantDrafts(device);
    const next = draftGrants.filter(
      (grant) => grant.rights.length > 0 && optionFor(grant.scope),
    );
    const scopes = new Set([
      ...original.map((grant) => grant.scope),
      ...next.map((grant) => grant.scope),
    ]);
    busyId = device.device.id;
    error = "";
    try {
      for (const scope of scopes) {
        const changes = diffRights(
          original.find((grant) => grant.scope === scope)?.rights ?? [],
          next.find((grant) => grant.scope === scope)?.rights ?? [],
        );
        if (!changes.add.length && !changes.remove.length) continue;
        const response = await fetch(
          `/api/auth/devices/${encodeURIComponent(device.device.id)}/grants`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope, ...changes }),
          },
        );
        if (!response.ok) throw new Error("Could not update device rights");
      }
      if (!(await loadDevices())) return;
      const refreshed = visibleDevices.find(
        (item) => item.device.id === device.device.id,
      );
      if (refreshed) draftGrants = deviceGrantDrafts(refreshed);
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
            if (!visibleDevices.length) void loadDevices();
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
        {#if visibleDevices.length}
          <ul class="grid gap-2">
            {#each visibleDevices as device (device.device.id)}
              <li
                class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 bg-white p-2 dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div class="flex min-w-0 items-center gap-2">
                  {#if scopeOptions.length}
                    <button
                      type="button"
                      aria-expanded={expandedDeviceId === device.device.id}
                      aria-controls={expandedDeviceId === device.device.id
                        ? `device-${device.device.id}-grants`
                        : undefined}
                      disabled={Boolean(busyId)}
                      class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md px-1 text-left hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-brand-700 dark:hover:bg-neutral-800"
                      onclick={() => toggleExpanded(device)}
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
                {#if expandedDeviceId === device.device.id}
                  <div
                    id={`device-${device.device.id}-grants`}
                    class="grid gap-2"
                  >
                    <GrantsEditor
                      {scopeOptions}
                      grants={draftGrants}
                      onchange={(next) => (draftGrants = next)}
                      minGrants={0}
                      lockedRights={(scope) => lockedRightsFor(device, scope)}
                      disabled={Boolean(busyId)}
                    />
                    <div class="flex justify-end gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={Boolean(busyId)}
                        onclick={cancelEdit}
                      >
                        {m.cancel()}
                      </Button>
                      <Button
                        size="sm"
                        disabled={Boolean(busyId) || !hasDraftChanges(device)}
                        onclick={() => void saveGrants(device)}
                      >
                        {m.save()}
                      </Button>
                    </div>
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
