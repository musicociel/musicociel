<script lang="ts">
  import { deviceSubject } from "@musicociel/auth";
  import { onMount } from "svelte";
  import QRCode from "qrcode";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig, type DeviceIdentity } from "#lib/api";
  import { buildAccessLinkUrl, preferredServerUrl } from "#lib/session-links";
  import { diffRights } from "../access-links.js";
  import { loadScopeOptions, type ScopeOption } from "../access-scopes.js";
  import { rightLabel } from "../rights-labels.js";
  import AccessLinks from "./AccessLinks.svelte";
  import AccessTokens from "./AccessTokens.svelte";
  import AccessUsers from "./AccessUsers.svelte";
  import Button from "./Button.svelte";
  import GrantsEditor from "./GrantsEditor.svelte";
  import StatusOverlay from "./StatusOverlay.svelte";

  interface ManagedGrant {
    scope: string;
    rights: string[];
    expires?: string;
    linkLabels?: string[];
    protected: boolean;
  }

  interface VisibleDevice {
    device: DeviceIdentity;
    grants: ManagedGrant[];
  }

  interface GroupRecord {
    id: string;
    name: string;
    members: string[];
    created: string;
  }

  interface VisibleGroup {
    group: GroupRecord;
    grants: ManagedGrant[];
  }

  interface GrantDraft {
    scope: string;
    rights: string[];
  }

  let apiConfig = $state<ApiConfig>();
  let visibleDevices = $state<VisibleDevice[]>([]);
  let visibleGroups = $state<VisibleGroup[]>([]);
  let scopeOptions = $state<ScopeOption[]>([]);
  let draftGrants = $state<GrantDraft[]>([]);
  let draftDeviceLabel = $state("");
  let draftGroupGrants = $state<GrantDraft[]>([]);
  let newGroupName = $state("");
  let loading = $state(true);
  let error = $state("");
  let busyId = $state("");
  let expandedDeviceId = $state("");
  let expandedGroupId = $state("");
  let tab = $state<"links" | "devices" | "groups" | "users" | "tokens">(
    "links",
  );
  let serverBaseUrl = $state("");
  let reconnectDeviceId = $state("");
  let reconnectUrl = $state("");
  let reconnectQr = $state("");

  const canManage = $derived(Boolean(apiConfig?.canManageAccess));
  const isSignedIn = $derived(Boolean(apiConfig?.user));
  const isServerAdmin = $derived(
    Boolean(apiConfig?.superuser || apiConfig?.rights.server.includes("admin")),
  );
  const canRevoke = $derived(isServerAdmin);

  function optionFor(scope: string): ScopeOption | undefined {
    return scopeOptions.find((option) => option.scope === scope);
  }

  function grantDrafts(grants: ManagedGrant[]): GrantDraft[] {
    return grants
      .filter(
        (grant) =>
          grant.rights.length > 0 && optionFor(grant.scope) !== undefined,
      )
      .map(({ scope, rights }) => ({ scope, rights: [...rights] }));
  }

  function deviceDisplayName(device: DeviceIdentity): string {
    return device.label ?? device.name;
  }

  async function makePermanent(device: VisibleDevice) {
    busyId = device.device.id;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/devices/${encodeURIComponent(device.device.id)}/make-permanent`,
        { method: "POST" },
      );
      if (!response.ok) throw new Error("Could not make device permanent");
      await loadDevices();
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  function earliestGrantExpiry(grants: ManagedGrant[]): string | undefined {
    const expiring = grants
      .filter((g) => g.rights.length > 0 && g.expires)
      .map((g) => g.expires!)
      .sort();
    return expiring[0];
  }

  function sourceLinkSummary(grants: ManagedGrant[]): string {
    const labels = [...new Set(grants.flatMap((g) => g.linkLabels ?? []))];
    return labels.join(", ");
  }

  function shortDate(iso: string): string {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
    }).format(new Date(iso));
  }

  function isDisplayDevice(device: VisibleDevice): boolean {
    return device.grants.some(
      (grant) => grant.scope === "server" && grant.rights.includes("display"),
    );
  }

  async function loadGroups(): Promise<boolean> {
    if (!isServerAdmin) {
      visibleGroups = [];
      return true;
    }
    const response = await fetch("/api/auth/groups", { cache: "no-store" });
    if (!response.ok) return false;
    const data = (await response.json()) as Array<
      VisibleGroup["group"] & { grants: VisibleGroup["grants"] }
    >;
    visibleGroups = data.map(({ grants, ...group }) => ({ group, grants }));
    if (
      expandedGroupId &&
      !visibleGroups.some((item) => item.group.id === expandedGroupId)
    ) {
      expandedGroupId = "";
      draftGroupGrants = [];
    }
    return true;
  }

  async function loadDevices(): Promise<boolean> {
    if (!canManage || !apiConfig) return false;
    loading = true;
    error = "";
    try {
      const [response, nextScopeOptions] = await Promise.all([
        fetch("/api/auth/devices", { cache: "no-store" }),
        loadScopeOptions(apiConfig),
        loadGroups(),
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
        draftDeviceLabel = "";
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
    if (
      !window.confirm(
        m.confirmRevokeDevice({ name: deviceDisplayName(device) }),
      )
    )
      return;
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

  async function createReconnectLink({ device }: VisibleDevice) {
    if (!isServerAdmin || busyId) return;
    busyId = device.id;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/devices/${encodeURIComponent(device.id)}/reconnect`,
        { method: "POST" },
      );
      if (!response.ok) throw new Error("Could not create reconnect link");
      const data = (await response.json()) as { secret: string };
      const url = buildAccessLinkUrl(
        data.secret,
        location.origin,
        location.hostname,
        serverBaseUrl || location.origin,
        "projector",
      );
      reconnectDeviceId = device.id;
      reconnectUrl = url;
      reconnectQr = await QRCode.toDataURL(url, { margin: 1, width: 320 });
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
    draftGrants = grantDrafts(device.grants);
    draftDeviceLabel = device.device.label ?? "";
    if (reconnectDeviceId !== device.device.id) {
      reconnectDeviceId = "";
      reconnectUrl = "";
      reconnectQr = "";
    }
  }

  function cancelEdit() {
    expandedDeviceId = "";
    draftGrants = [];
    draftDeviceLabel = "";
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

  function grantsSummary(grants: ManagedGrant[]): string {
    return grants
      .flatMap((grant) => {
        const option = optionFor(grant.scope);
        const right = primaryRight(grant);
        return right && option && grant.rights.length
          ? [`${option.label}: ${rightLabel(right, grant.scope)}`]
          : [];
      })
      .join(" · ");
  }

  function hasGrantDiff(original: GrantDraft[], draft: GrantDraft[]): boolean {
    const next = draft.filter(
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

  function hasDeviceDraftChanges(device: VisibleDevice): boolean {
    const labelChanged =
      isServerAdmin &&
      draftDeviceLabel.trim() !== (device.device.label ?? "").trim();
    return (
      labelChanged || hasGrantDiff(grantDrafts(device.grants), draftGrants)
    );
  }

  async function saveDevice(device: VisibleDevice) {
    if (
      busyId ||
      expandedDeviceId !== device.device.id ||
      !hasDeviceDraftChanges(device)
    )
      return;
    const original = grantDrafts(device.grants);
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
      if (
        isServerAdmin &&
        draftDeviceLabel.trim() !== (device.device.label ?? "").trim()
      ) {
        const labelResponse = await fetch(
          `/api/auth/devices/${encodeURIComponent(device.device.id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label: draftDeviceLabel.trim() }),
          },
        );
        if (!labelResponse.ok) throw new Error("Could not update device label");
      }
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
      if (refreshed) {
        draftGrants = grantDrafts(refreshed.grants);
        draftDeviceLabel = refreshed.device.label ?? "";
      }
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  async function toggleDeviceGroupMembership(
    deviceId: string,
    groupItem: VisibleGroup,
  ) {
    if (!isServerAdmin || busyId) return;
    const subject = deviceSubject(deviceId);
    const isMember = groupItem.group.members.includes(subject);
    busyId = deviceId;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/groups/${encodeURIComponent(groupItem.group.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isMember ? { removeMembers: [subject] } : { addMembers: [subject] },
          ),
        },
      );
      if (!response.ok) throw new Error("Could not update group membership");
      await loadGroups();
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  async function createGroup() {
    if (!isServerAdmin || busyId || !newGroupName.trim()) return;
    busyId = "new-group";
    error = "";
    try {
      const response = await fetch("/api/auth/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newGroupName.trim() }),
      });
      if (!response.ok) throw new Error("Could not create group");
      newGroupName = "";
      await loadGroups();
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  async function deleteGroup(item: VisibleGroup) {
    if (!isServerAdmin || busyId) return;
    if (!window.confirm(m.confirmDeleteGroup({ name: item.group.name })))
      return;
    busyId = item.group.id;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/groups/${encodeURIComponent(item.group.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok && response.status !== 404)
        throw new Error("Could not delete group");
      await loadGroups();
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  function toggleExpandedGroup(item: VisibleGroup) {
    if (busyId) return;
    if (expandedGroupId === item.group.id) {
      expandedGroupId = "";
      draftGroupGrants = [];
      return;
    }
    expandedGroupId = item.group.id;
    draftGroupGrants = grantDrafts(item.grants);
  }

  async function saveGroupGrants(item: VisibleGroup) {
    if (
      busyId ||
      expandedGroupId !== item.group.id ||
      !hasGrantDiff(grantDrafts(item.grants), draftGroupGrants)
    )
      return;
    const original = grantDrafts(item.grants);
    const next = draftGroupGrants.filter(
      (grant) => grant.rights.length > 0 && optionFor(grant.scope),
    );
    const scopes = new Set([
      ...original.map((grant) => grant.scope),
      ...next.map((grant) => grant.scope),
    ]);
    busyId = item.group.id;
    error = "";
    try {
      for (const scope of scopes) {
        const changes = diffRights(
          original.find((grant) => grant.scope === scope)?.rights ?? [],
          next.find((grant) => grant.scope === scope)?.rights ?? [],
        );
        if (!changes.add.length && !changes.remove.length) continue;
        const response = await fetch(
          `/api/auth/groups/${encodeURIComponent(item.group.id)}/grants`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope, ...changes }),
          },
        );
        if (!response.ok) throw new Error("Could not update group rights");
      }
      await loadGroups();
      const refreshed = visibleGroups.find(
        (group) => group.group.id === item.group.id,
      );
      if (refreshed) draftGroupGrants = grantDrafts(refreshed.grants);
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
  {#if canManage || isSignedIn}
    <div
      class="flex flex-wrap gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900"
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
          class={`min-h-10 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium ${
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
          class={`min-h-10 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium ${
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
        {#if isServerAdmin}
          <button
            type="button"
            role="tab"
            aria-selected={tab === "groups"}
            id="access-groups-button"
            aria-controls="access-groups-tab"
            class={`min-h-10 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium ${
              tab === "groups"
                ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
                : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300"
            }`}
            onclick={() => {
              tab = "groups";
              void loadGroups();
            }}
          >
            {m.groups()}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "users"}
            id="access-users-button"
            aria-controls="access-users-tab"
            class={`min-h-10 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium ${
              tab === "users"
                ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
                : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300"
            }`}
            onclick={() => (tab = "users")}
          >
            {m.users()}
          </button>
        {/if}
      {/if}
      {#if isSignedIn}
        <button
          type="button"
          role="tab"
          aria-selected={tab === "tokens" || !canManage}
          id="access-tokens-button"
          aria-controls="access-tokens-tab"
          class={`min-h-10 flex-1 cursor-pointer rounded-md px-3 text-sm font-medium ${
            tab === "tokens" || !canManage
              ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
              : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300"
          }`}
          onclick={() => (tab = "tokens")}
        >
          {m.tokens()}
        </button>
      {/if}
    </div>
    {#if canManage && tab === "links"}
      <div
        id="access-links-tab"
        role="tabpanel"
        aria-labelledby="access-links-button"
        class="relative"
      >
        <StatusOverlay {error} />
        <AccessLinks {serverBaseUrl} />
      </div>
    {:else if tab === "devices"}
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
                        <span
                          class="flex min-w-0 flex-wrap items-center gap-1.5"
                        >
                          <span class="break-words text-sm font-semibold">
                            {deviceDisplayName(device.device)}
                          </span>
                          <code
                            class="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[11px] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
                          >
                            {device.device.code}
                          </code>
                          {#if !device.device.label}
                            <span
                              class="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200"
                            >
                              {m.selfNamed()}
                            </span>
                          {/if}
                          {#if device.device.id === apiConfig?.device?.id}
                            <span
                              class="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                            >
                              {m.thisDevice()}
                            </span>
                          {/if}
                        </span>
                        <span
                          title={grantsSummary(device.grants)}
                          class="block min-w-0 truncate text-xs text-neutral-600 dark:text-neutral-300"
                        >
                          {#if device.device.label}
                            {m.selfNamed()}: "{device.device.name}"
                            {#if grantsSummary(device.grants)}
                              · {grantsSummary(device.grants)}
                            {/if}
                          {:else}
                            {grantsSummary(device.grants)}
                          {/if}
                        </span>
                        <span
                          class="block min-w-0 truncate text-[11px] text-neutral-500 dark:text-neutral-400"
                        >
                          {m.lastSeen({
                            date: shortDate(device.device.lastSeen),
                          })}
                          {#if earliestGrantExpiry(device.grants)}
                            · {m.grantExpires({
                              date: shortDate(
                                earliestGrantExpiry(device.grants)!,
                              ),
                            })}
                          {:else if device.grants.some((g) => g.rights.length > 0)}
                            · {m.permanent()}
                          {/if}
                          {#if sourceLinkSummary(device.grants)}
                            · {m.viaLink({
                              link: sourceLinkSummary(device.grants),
                            })}
                          {/if}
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
                      <span class="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span class="break-words text-sm font-semibold">
                          {deviceDisplayName(device.device)}
                        </span>
                        <code
                          class="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[11px] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
                        >
                          {device.device.code}
                        </code>
                        {#if device.device.id === apiConfig?.device?.id}
                          <span
                            class="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                          >
                            {m.thisDevice()}
                          </span>
                        {/if}
                      </span>
                      <span
                        title={grantsSummary(device.grants)}
                        class="block min-w-0 truncate text-xs text-neutral-600 dark:text-neutral-300"
                      >
                        {grantsSummary(device.grants)}
                      </span>
                    </div>
                  {/if}
                  {#if isServerAdmin && earliestGrantExpiry(device.grants)}
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busyId === device.device.id}
                      onclick={() => void makePermanent(device)}
                    >
                      {m.makePermanent()}
                    </Button>
                  {/if}
                  {#if isServerAdmin && isDisplayDevice(device)}
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busyId === device.device.id}
                      onclick={() => void createReconnectLink(device)}
                    >
                      {m.reconnectDisplay()}
                    </Button>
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
                {#if reconnectDeviceId === device.device.id && reconnectUrl}
                  <div
                    class="grid gap-2 rounded-lg border border-brand-200 bg-brand-50/50 p-3 dark:border-brand-900 dark:bg-brand-950/30"
                  >
                    <p
                      class="text-xs font-semibold text-brand-900 dark:text-brand-100"
                    >
                      {m.reconnectLinkTitle()}
                    </p>
                    <input
                      readonly
                      value={reconnectUrl}
                      class="min-h-9 w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-2 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                      onfocus={(event) => event.currentTarget.select()}
                    />
                    {#if reconnectQr}
                      <img
                        src={reconnectQr}
                        alt={m.reconnectLinkTitle()}
                        class="mx-auto size-56 max-w-full rounded-lg border border-neutral-200 bg-white p-2"
                      />
                    {/if}
                  </div>
                {/if}
                {#if expandedDeviceId === device.device.id}
                  <div
                    id={`device-${device.device.id}-grants`}
                    class="grid gap-3"
                  >
                    {#if isServerAdmin}
                      <label class="grid gap-1 text-sm">
                        <span
                          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
                        >
                          {m.deviceLabel()}
                        </span>
                        <input
                          bind:value={draftDeviceLabel}
                          maxlength="60"
                          placeholder={m.deviceLabelPlaceholder()}
                          disabled={Boolean(busyId)}
                          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
                        />
                      </label>
                      {#if visibleGroups.length}
                        <fieldset class="grid gap-1.5">
                          <legend
                            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
                          >
                            {m.groups()}
                          </legend>
                          <div class="flex flex-wrap gap-2">
                            {#each visibleGroups as item (item.group.id)}
                              <label
                                class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs dark:border-neutral-700"
                              >
                                <input
                                  type="checkbox"
                                  checked={item.group.members.includes(
                                    deviceSubject(device.device.id),
                                  )}
                                  onchange={() =>
                                    void toggleDeviceGroupMembership(
                                      device.device.id,
                                      item,
                                    )}
                                  disabled={Boolean(busyId)}
                                />
                                <span>{item.group.name}</span>
                              </label>
                            {/each}
                          </div>
                        </fieldset>
                      {/if}
                    {/if}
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
                        disabled={Boolean(busyId) ||
                          !hasDeviceDraftChanges(device)}
                        onclick={() => void saveDevice(device)}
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
    {:else if tab === "groups" && isServerAdmin}
      <div
        id="access-groups-tab"
        role="tabpanel"
        aria-labelledby="access-groups-button"
        class="relative grid gap-3"
      >
        <StatusOverlay {error} />
        <form
          class="flex gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            void createGroup();
          }}
        >
          <input
            bind:value={newGroupName}
            maxlength="60"
            placeholder={m.groupNamePlaceholder()}
            aria-label={m.newGroup()}
            disabled={Boolean(busyId)}
            class="min-h-10 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          />
          <Button
            type="submit"
            disabled={Boolean(busyId) || !newGroupName.trim()}
          >
            {m.createGroup()}
          </Button>
        </form>
        {#if visibleGroups.length}
          <ul class="grid gap-2">
            {#each visibleGroups as item (item.group.id)}
              <li
                class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 bg-white p-2 dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div class="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    aria-expanded={expandedGroupId === item.group.id}
                    disabled={Boolean(busyId)}
                    class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md px-1 text-left hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-brand-700 dark:hover:bg-neutral-800"
                    onclick={() => toggleExpandedGroup(item)}
                  >
                    <span class="grid min-w-0 gap-0.5">
                      <span class="flex items-center gap-2">
                        <span class="break-words text-sm font-semibold">
                          {item.group.name}
                        </span>
                        <span
                          class="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                        >
                          {m.groupMembers()}: {item.group.members.length}
                        </span>
                      </span>
                      <span
                        class="block min-w-0 truncate text-xs text-neutral-600 dark:text-neutral-300"
                      >
                        {grantsSummary(item.grants)}
                      </span>
                    </span>
                    <span
                      aria-hidden="true"
                      class="shrink-0 text-sm font-semibold text-neutral-500"
                    >
                      {expandedGroupId === item.group.id ? "−" : "+"}
                    </span>
                  </button>
                  <button
                    type="button"
                    class="min-h-10 shrink-0 cursor-pointer rounded-lg border border-red-300 px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                    disabled={busyId === item.group.id}
                    onclick={() => void deleteGroup(item)}
                  >
                    {m.deleteGroup()}
                  </button>
                </div>
                {#if expandedGroupId === item.group.id}
                  <div class="grid gap-2">
                    <GrantsEditor
                      {scopeOptions}
                      grants={draftGroupGrants}
                      onchange={(next) => (draftGroupGrants = next)}
                      minGrants={0}
                      disabled={Boolean(busyId)}
                    />
                    <div class="flex justify-end gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={Boolean(busyId)}
                        onclick={() => {
                          expandedGroupId = "";
                          draftGroupGrants = [];
                        }}
                      >
                        {m.cancel()}
                      </Button>
                      <Button
                        size="sm"
                        disabled={Boolean(busyId) ||
                          !hasGrantDiff(
                            grantDrafts(item.grants),
                            draftGroupGrants,
                          )}
                        onclick={() => void saveGroupGrants(item)}
                      >
                        {m.save()}
                      </Button>
                    </div>
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        {:else}
          <p class="text-sm text-neutral-600 dark:text-neutral-300">
            {m.noGroups()}
          </p>
        {/if}
      </div>
    {:else if canManage && isServerAdmin && tab === "users"}
      <div
        id="access-users-tab"
        role="tabpanel"
        aria-labelledby="access-users-button"
      >
        <AccessUsers {scopeOptions} />
      </div>
    {:else if isSignedIn && (tab === "tokens" || !canManage)}
      <div
        id="access-tokens-tab"
        role="tabpanel"
        aria-labelledby="access-tokens-button"
      >
        <AccessTokens {scopeOptions} />
      </div>
    {/if}
  {:else}
    <p class="text-sm text-neutral-600 dark:text-neutral-300">
      {m.accessLocalOnly()}
    </p>
  {/if}
</div>
