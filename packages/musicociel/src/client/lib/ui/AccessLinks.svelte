<script lang="ts">
  import { MAX_LINK_GRANTS, type LinkTarget } from "@musicociel/auth";
  import { onMount, tick } from "svelte";
  import {
    Copy,
    CopyPlus,
    Pause,
    Pencil,
    Play,
    Plus,
    QrCode,
    RotateCw,
    X,
  } from "@lucide/svelte";
  import QRCode from "qrcode";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig } from "#lib/api";
  import { loadScopeOptions, type ScopeOption } from "../access-scopes.js";
  import { directGrantsForRequest, invalidMaxUses } from "../access-links.js";
  import {
    buildAccessLinkUrl,
    preferredServerUrl,
    type LinkDisplayMode,
  } from "../session-links.js";
  import { getLocale } from "../paraglide/runtime.js";
  import { rightLabel, scopeLabel } from "../rights-labels.js";
  import Button from "./Button.svelte";
  import { dismissDialogOnEscape } from "./dialog-escape.js";
  import GrantsEditor from "./GrantsEditor.svelte";
  import IconButton from "./IconButton.svelte";

  interface LinkGrant {
    scope: string;
    rights: string[];
  }

  interface AccessLink {
    id: string;
    label: string;
    grants: LinkGrant[];
    groups?: string[];
    target?: LinkTarget;
    disabled?: boolean;
    createdBy: string;
    secret?: string;
    manageable: boolean;
    created: string;
    expires?: string;
    maxUses?: number;
    grantDurationMinutes?: number | null;
    redeemedDeviceCount?: number;
    uses: number;
    revoked: boolean;
  }

  interface GroupSummary {
    id: string;
    name: string;
  }

  interface Props {
    serverBaseUrl?: string;
    scope?: string;
    active?: boolean;
    ended?: boolean;
    refreshVersion?: number;
  }

  let {
    serverBaseUrl = "",
    scope = "",
    active = true,
    ended = false,
    refreshVersion = 0,
  }: Props = $props();
  let apiConfig = $state<ApiConfig>();
  let scopeOptions = $state<ScopeOption[]>([]);
  let groups = $state<GroupSummary[]>([]);
  let links = $state<AccessLink[]>([]);
  let detectedServerBaseUrl = $state("");
  let filterScope = $state("");
  let loading = $state(true);
  let busy = $state(false);
  let error = $state("");
  let status = $state("");
  let editorOpen = $state(false);
  let editorMode = $state<"create" | "edit" | "duplicate">("create");
  let editingLink = $state<AccessLink>();
  let draftLabel = $state("");
  let draftGrants = $state<LinkGrant[]>([]);
  let draftGroups = $state<string[]>([]);
  let draftTarget = $state<LinkTarget>("any");
  let expiryMinutes = $state("0");
  let grantDuration = $state("default");
  let revokeLinkDevicesToo = $state(false);
  let maxUses = $state<number>();
  let maxUsesInput = $state<HTMLInputElement | null>(null);
  let shownQrId = $state("");
  let copyVariantsId = $state("");
  let qrCode = $state("");
  let qrUrl = $state("");
  let qrRequest = 0;
  let revokeTarget = $state<AccessLink>();
  let manualCopyId = $state("");
  let manualCopySecret = $state("");
  const manualCopyUrl = $derived(linkUrl(manualCopySecret));
  let manualCopyInput = $state<HTMLInputElement | null>(null);
  let lastRefreshVersion = -1;

  const visibleLinks = $derived(
    filterScope
      ? links.filter((link) =>
          link.grants.some((grant) => grant.scope === filterScope),
        )
      : links,
  );

  function defaultLabel(scope: string): string {
    if (scope === "server") return m.access();
    if (scope.startsWith("display:")) return m.rightUseDisplay();
    if (scope.startsWith("library:")) return m.readPreset();
    return m.followPreset();
  }

  function optionFor(scope: string): ScopeOption | undefined {
    return scopeOptions.find((option) => option.scope === scope);
  }

  const draftIncludesDisplay = $derived(
    draftGrants.some(
      (grant) => grant.scope === "server" && grant.rights.includes("display"),
    ),
  );
  const canManageGroups = $derived(
    Boolean(apiConfig?.superuser || apiConfig?.rights.server.includes("admin")),
  );

  function groupName(id: string): string {
    return groups.find((group) => group.id === id)?.name ?? id;
  }

  function targetLabel(target?: LinkTarget): string {
    if (target === "device") return m.linkTargetDevice();
    if (target === "user") return m.linkTargetUser();
    return m.linkTargetAny();
  }

  function toggleDraftGroup(groupId: string) {
    draftGroups = draftGroups.includes(groupId)
      ? draftGroups.filter((id) => id !== groupId)
      : [...draftGroups, groupId];
  }

  function startCreate() {
    const selectedScope =
      (filterScope && optionFor(filterScope) ? filterScope : "") ||
      scopeOptions[0]?.scope;
    if (!selectedScope) return;
    editorMode = "create";
    editingLink = undefined;
    draftLabel = defaultLabel(selectedScope);
    draftGrants = [{ scope: selectedScope, rights: [] }];
    draftGroups = [];
    draftTarget = "any";
    expiryMinutes = "0";
    grantDuration = "default";
    maxUses = undefined;
    error = "";
    editorOpen = true;
  }

  function startEdit(link: AccessLink, mode: "edit" | "duplicate") {
    if (mode === "edit" && !link.manageable) return;
    editorMode = mode;
    editingLink = mode === "edit" ? link : undefined;
    draftLabel =
      mode === "duplicate"
        ? `${link.label} (${m.linkCopySuffix()})`
        : link.label;
    draftGrants = link.grants.map(({ scope, rights }) => ({
      scope,
      rights:
        mode === "duplicate"
          ? rights.filter((right) => optionFor(scope)?.rights.includes(right))
          : [...rights],
    }));
    draftGroups = [...(link.groups ?? [])];
    draftTarget = link.target ?? "any";
    expiryMinutes = "0";
    maxUses = mode === "duplicate" ? link.maxUses : undefined;
    error = "";
    editorOpen = true;
  }

  function linkUrl(secret: string, display?: LinkDisplayMode): string {
    return buildAccessLinkUrl(
      secret,
      location.origin,
      location.hostname,
      serverBaseUrl || detectedServerBaseUrl || location.origin,
      display,
    );
  }

  function showCopyVariants(link: AccessLink) {
    if (hasSessionGrant(link) || hasNamedDisplayGrant(link)) {
      copyVariantsId = copyVariantsId === link.id ? "" : link.id;
      return;
    }
    void copyLink(link);
  }

  function hasSessionGrant(link: AccessLink): boolean {
    return link.grants.some((grant) => grant.scope.startsWith("session:"));
  }

  function hasNamedDisplayGrant(link: AccessLink): boolean {
    return link.grants.some(
      (grant) => grant.scope === "server" && grant.rights.includes("display"),
    );
  }

  async function loadLinks() {
    const query = filterScope
      ? `?scope=${encodeURIComponent(filterScope)}`
      : "";
    const response = await fetch(`/api/auth/links${query}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Could not load access links");
    links = (await response.json()) as AccessLink[];
    if (
      shownQrId &&
      !links.some((link) => link.id === shownQrId && link.secret)
    ) {
      shownQrId = "";
      qrCode = "";
    }
  }

  async function loadGroups() {
    if (!canManageGroups) {
      groups = [];
      return;
    }
    const response = await fetch("/api/auth/groups", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as GroupSummary[];
    groups = data.map((item) => ({ id: item.id, name: item.name }));
  }

  async function refresh() {
    loading = true;
    error = "";
    try {
      const firstLoad = scopeOptions.length === 0;
      const [options] = await Promise.all([
        loadScopeOptions(apiConfig!),
        loadLinks(),
        loadGroups(),
      ]);
      scopeOptions = options;
      if (firstLoad)
        filterScope = options.some((option) => option.scope === scope)
          ? scope
          : "";
    } catch {
      error = m.error();
    } finally {
      loading = false;
    }
  }

  async function submitEditor() {
    if (
      invalidMaxUses(
        maxUsesInput?.value ?? "",
        maxUsesInput?.validity.badInput ?? false,
      )
    ) {
      error = m.invalidMaxUses();
      return;
    }
    const availableGrants = draftGrants.filter(
      (grant) => optionFor(grant.scope) && grant.rights.length > 0,
    );
    const hasInvalidGrant = draftGrants.some(
      (grant) =>
        optionFor(grant.scope) && !grant.rights.length && !draftGroups.length,
    );
    if (
      busy ||
      !draftLabel.trim() ||
      (!availableGrants.length && !draftGroups.length) ||
      hasInvalidGrant ||
      new Set(availableGrants.map((grant) => grant.scope)).size !==
        availableGrants.length
    )
      return;
    busy = true;
    error = "";
    status = "";
    const grants = directGrantsForRequest(availableGrants);
    const effectiveTarget: LinkTarget = draftIncludesDisplay
      ? "device"
      : draftTarget;
    try {
      const editingId = editorMode === "edit" ? editingLink?.id : undefined;
      const updating = editingId !== undefined;
      const response = await fetch(
        updating
          ? `/api/auth/links/${encodeURIComponent(editingId)}`
          : "/api/auth/links",
        {
          method: updating ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            updating
              ? {
                  label: draftLabel.trim(),
                  target: effectiveTarget,
                  ...(canManageGroups ? { groups: draftGroups } : {}),
                  ...(editingLink &&
                  !isExpired(editingLink) &&
                  !sameLinkGrants(grants, editingLink.grants)
                    ? { grants }
                    : {}),
                }
              : {
                  label: draftLabel.trim(),
                  grants,
                  ...(canManageGroups && draftGroups.length
                    ? { groups: draftGroups }
                    : {}),
                  target: effectiveTarget,
                  ...(expiryMinutes !== "0"
                    ? { expiresInMinutes: Number(expiryMinutes) }
                    : {}),
                  ...(grantDuration === "permanent"
                    ? { grantDurationMinutes: null }
                    : grantDuration !== "default"
                      ? { grantDurationMinutes: Number(grantDuration) }
                      : {}),
                  ...(maxUses !== undefined ? { maxUses } : {}),
                },
          ),
        },
      );
      if (!response.ok) throw new Error("Could not save access link");
      const result = (await response.json()) as {
        link?: AccessLink;
        secret?: string;
      };
      if (result.link?.secret && shownQrId === result.link.id)
        qrUrl = linkUrl(result.link.secret);
      editorOpen = false;
      status = editorMode === "edit" ? m.linkUpdated() : m.linkCreated();
      await loadLinks();
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  async function toggleDisabled(link: AccessLink) {
    if (!link.manageable || busy) return;
    busy = true;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/links/${encodeURIComponent(link.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ disabled: !link.disabled }),
        },
      );
      if (!response.ok) throw new Error("Could not update access link");
      await loadLinks();
      status = m.linkUpdated();
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  async function rotateLink(link: AccessLink) {
    if (!link.manageable || busy) return;
    if (!window.confirm(m.confirmRotateLink({ label: link.label }))) return;
    busy = true;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/links/${encodeURIComponent(link.id)}/rotate`,
        { method: "POST" },
      );
      if (!response.ok) throw new Error("Could not rotate access link");
      const result = (await response.json()) as {
        link?: AccessLink;
        secret?: string;
      };
      await loadLinks();
      const secret = result.secret ?? result.link?.secret;
      if (secret) {
        links = links.map((item) =>
          item.id === link.id
            ? { ...item, ...(result.link ?? {}), secret }
            : item,
        );
        manualCopyId = link.id;
        manualCopySecret = secret;
        if (shownQrId === link.id) {
          qrUrl = "";
          await refreshQr(links.find((item) => item.id === link.id));
        }
      }
      status = m.linkRotated();
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  async function revokeDevicesForLink(link: AccessLink) {
    busy = true;
    error = "";
    status = "";
    try {
      const response = await fetch(
        `/api/auth/links/${encodeURIComponent(link.id)}/revoke-devices`,
        { method: "POST" },
      );
      if (!response.ok) throw new Error("Could not revoke link devices");
      await loadLinks();
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  async function revokeLink() {
    if (!revokeTarget || busy) return;
    busy = true;
    error = "";
    try {
      const suffix = revokeLinkDevicesToo ? "?revokeDevices=1" : "";
      const response = await fetch(
        `/api/auth/links/${encodeURIComponent(revokeTarget.id)}${suffix}`,
        { method: "DELETE" },
      );
      revokeLinkDevicesToo = false;
      if (!response.ok && response.status !== 404)
        throw new Error("Could not revoke access link");
      links = links.filter((link) => link.id !== revokeTarget?.id);
      if (shownQrId === revokeTarget.id) {
        shownQrId = "";
        qrCode = "";
      }
      revokeTarget = undefined;
      status = m.linkRevoked();
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  function refreshQr(link?: AccessLink): Promise<void> {
    const url = link?.secret ? linkUrl(link.secret) : "";
    qrUrl = url;
    const request = ++qrRequest;
    qrCode = "";
    if (!link?.secret) return Promise.resolve();
    return QRCode.toDataURL(url, { margin: 1, width: 400 })
      .then((code) => {
        if (request === qrRequest && shownQrId === link.id) qrCode = code;
      })
      .catch(() => {
        if (request === qrRequest) error = m.error();
      });
  }

  async function toggleQr(link: AccessLink) {
    if (!link.secret) return;
    if (shownQrId === link.id) {
      shownQrId = "";
      qrCode = "";
      qrUrl = "";
      return;
    }
    shownQrId = link.id;
    await refreshQr(link);
  }

  function copyWithHiddenTextarea(value: string): boolean {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-10000px";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.focus();
    textarea.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    textarea.remove();
    return copied;
  }

  async function copyLink(link: AccessLink, display?: LinkDisplayMode) {
    if (!link.secret) return;
    const url = linkUrl(link.secret, display);
    copyVariantsId = "";
    try {
      await navigator.clipboard.writeText(url);
      status = m.copied();
    } catch {
      if (copyWithHiddenTextarea(url)) {
        status = m.copied();
        return;
      }
      manualCopyId = link.id;
      manualCopySecret = link.secret;
      await tick();
      manualCopyInput?.focus();
      manualCopyInput?.select();
    }
  }

  function canRevoke(link: AccessLink): boolean {
    return Boolean(
      link.manageable ||
      (link.createdBy === apiConfig?.device?.id &&
        link.grants.every((grant) => optionFor(grant.scope))),
    );
  }

  function sameLinkGrants(
    a: readonly { scope: string; rights: readonly string[] }[],
    b: readonly { scope: string; rights: readonly string[] }[],
  ): boolean {
    const key = (grants: typeof a) =>
      JSON.stringify(
        grants.map(({ scope, rights }) => [scope, [...rights].sort()] as const),
      );
    return key(a) === key(b);
  }

  function isExpired(link: AccessLink): boolean {
    return link.expires !== undefined && Date.parse(link.expires) <= Date.now();
  }

  onMount(() => {
    filterScope = scope;
    if (!serverBaseUrl)
      void fetch("/server.json", { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) return;
          const info = (await response.json()) as { urls?: unknown };
          detectedServerBaseUrl = preferredServerUrl(
            info.urls,
            location.origin,
          );
        })
        .catch(() => {
          detectedServerBaseUrl = location.origin;
        });
    void loadApiConfig()
      .then(async (config) => {
        apiConfig = config;
        if (active && !ended) {
          lastRefreshVersion = refreshVersion;
          await refresh();
        }
      })
      .catch(() => {
        error = m.error();
        loading = false;
      });
  });

  $effect(() => {
    const version = refreshVersion;
    if (!active || ended || !apiConfig || version === lastRefreshVersion)
      return;
    lastRefreshVersion = version;
    void refresh();
  });

  $effect(() => {
    const link = links.find((item) => item.id === shownQrId);
    if (link?.secret && linkUrl(link.secret) !== qrUrl) void refreshQr(link);
  });
</script>

<div class="grid min-w-0 gap-3">
  <div class="flex min-w-0 flex-wrap items-end justify-between gap-3">
    {#if !scope}
      <label class="grid min-w-0 flex-1 gap-1 text-sm">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.scopeFilter()}
        </span>
        <select
          bind:value={filterScope}
          onchange={() => {
            error = "";
            void loadLinks().catch(() => (error = m.error()));
          }}
          class="min-h-10 min-w-0 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">{m.allScopes()}</option>
          {#each scopeOptions as option (option.scope)}
            <option value={option.scope}>{option.label}</option>
          {/each}
        </select>
      </label>
    {/if}
    <Button
      icon={Plus}
      ariaLabel={m.createAccessLink()}
      title={m.createAccessLink()}
      disabled={!scopeOptions.length || busy || ended}
      onclick={startCreate}
    >
      {m.newAccessLink()}
    </Button>
  </div>
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">{error}</p>
  {/if}
  {#if status}
    <p class="text-sm text-neutral-600 dark:text-neutral-300" role="status">
      {status}
    </p>
  {/if}
  {#if loading}
    <span class="sr-only" role="status">{m.loading()}</span>
  {/if}
  {#if visibleLinks.length}
    <ul class="grid gap-2">
      {#each visibleLinks as link (link.id)}
        <li
          class="grid min-w-0 gap-1 rounded-lg border border-neutral-200 bg-white p-2 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <p
              class="flex min-w-[8rem] flex-1 flex-wrap items-center gap-1.5 break-words text-sm font-semibold"
            >
              <span class={link.disabled ? "line-through opacity-60" : ""}>
                {link.label}
              </span>
              {#if link.disabled}
                <span
                  class="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200"
                >
                  {m.linkDisabled()}
                </span>
              {/if}
              {#if link.target && link.target !== "any"}
                <span
                  class="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                >
                  {targetLabel(link.target)}
                </span>
              {/if}
            </p>
            <div class="ml-auto flex shrink-0 flex-nowrap items-center gap-0.5">
              {#if link.secret}
                <IconButton
                  icon={Copy}
                  label={m.copyAccessLink()}
                  expanded={copyVariantsId === link.id}
                  controls={`copy-variants-${link.id}`}
                  onclick={() => showCopyVariants(link)}
                />
                <IconButton
                  icon={QrCode}
                  label={shownQrId === link.id ? m.hideQr() : m.showQr()}
                  onclick={() => void toggleQr(link)}
                />
              {/if}
              <IconButton
                icon={CopyPlus}
                label={m.duplicateLink()}
                onclick={() => startEdit(link, "duplicate")}
              />
              {#if link.manageable}
                <IconButton
                  icon={link.disabled ? Play : Pause}
                  label={link.disabled ? m.enableLink() : m.disableLink()}
                  onclick={() => void toggleDisabled(link)}
                />
                {#if !isExpired(link)}
                  <IconButton
                    icon={RotateCw}
                    label={m.rotateLink()}
                    onclick={() => void rotateLink(link)}
                  />
                {/if}
                <IconButton
                  icon={Pencil}
                  label={m.editLink()}
                  onclick={() => startEdit(link, "edit")}
                />
              {/if}
              {#if canRevoke(link)}
                <IconButton
                  icon={X}
                  label={m.revokeAccessLink()}
                  onclick={() => (revokeTarget = link)}
                />
              {/if}
            </div>
          </div>
          {#if copyVariantsId === link.id}
            <div
              id={`copy-variants-${link.id}`}
              class="flex flex-wrap gap-1"
              role="group"
              aria-label={m.linkCopyVariant()}
            >
              {#if hasSessionGrant(link)}
                <Button
                  variant="secondary"
                  size="sm"
                  onclick={() => void copyLink(link)}
                >
                  {m.copyFollowLink()}
                </Button>
              {/if}
              <Button
                variant="secondary"
                size="sm"
                onclick={() => void copyLink(link, "projector")}
              >
                {m.copyProjectorLink()}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onclick={() => void copyLink(link, "obs")}
              >
                {m.copyObsLink()}
              </Button>
              {#if hasSessionGrant(link)}
                <p
                  class="basis-full text-xs text-neutral-500 dark:text-neutral-400"
                >
                  {m.obsLinkHelp()}
                </p>
              {/if}
            </div>
          {/if}
          <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {#if link.groups?.length}
              <div class="flex flex-wrap items-center gap-1">
                {#each link.groups as groupId (groupId)}
                  <span
                    class="rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-medium text-brand-800 dark:bg-brand-950 dark:text-brand-200"
                  >
                    {groupName(groupId)}
                  </span>
                {/each}
              </div>
            {/if}
            {#each link.grants as grant (grant.scope)}
              <div
                class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1"
              >
                {#if !scope || grant.scope !== scope}
                  <span
                    class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
                  >
                    {optionFor(grant.scope)?.label ?? scopeLabel(grant.scope)}
                  </span>
                {/if}
                <div class="flex flex-wrap gap-1">
                  {#each grant.rights as right (right)}
                    <span
                      class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                    >
                      {rightLabel(right, grant.scope)}
                    </span>
                  {/each}
                </div>
              </div>
            {/each}
            <p class="text-[11px] text-neutral-500 dark:text-neutral-400">
              {#if link.maxUses !== undefined}
                {m.linkUsageLimited({ used: link.uses, max: link.maxUses })}
              {:else if link.uses === 1}
                {m.linkUsageSingular()} · {m.unlimited()}
              {:else}
                {m.linkUsagePlural({ count: link.uses })} · {m.unlimited()}
              {/if}
              {#if link.expires}
                · {m.linkExpires({
                  date: new Intl.DateTimeFormat(getLocale(), {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  }).format(new Date(link.expires)),
                })}
              {/if}
            </p>
            {#if link.manageable && (link.redeemedDeviceCount ?? 0) > 0}
              <div class="pt-1">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onclick={() => void revokeDevicesForLink(link)}
                >
                  {m.revokeLinkDevices({
                    count: link.redeemedDeviceCount ?? 0,
                  })}
                </Button>
              </div>
            {/if}
          </div>
          {#if !link.manageable}
            <p class="text-[11px] text-neutral-500 dark:text-neutral-400">
              {m.linkNotManageable()}
            </p>
          {/if}
          {#if manualCopyId === link.id}
            <label class="grid min-w-0 gap-1">
              <span class="text-xs text-neutral-600 dark:text-neutral-300">
                {m.copyLinkManually()}
              </span>
              <input
                bind:this={manualCopyInput}
                aria-label={m.copyLinkManually()}
                readonly
                value={manualCopyUrl}
                class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-300 bg-neutral-50 px-2 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                onfocus={(event) => event.currentTarget.select()}
              />
            </label>
          {/if}
          {#if shownQrId === link.id && qrCode}
            <img
              class="mx-auto size-80 max-w-full rounded-lg border border-neutral-200 bg-white p-2 shadow-sm"
              src={qrCode}
              alt={m.showQr()}
            />
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-sm text-neutral-500 dark:text-neutral-400">
      {m.noAccessLinks()}
    </p>
  {/if}
</div>

{#if editorOpen}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget) editorOpen = false;
    }}
  >
    <div
      class="grid max-h-[90dvh] w-full max-w-lg gap-4 overflow-y-auto rounded-t-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl"
      role="dialog"
      aria-modal="true"
      aria-label={m.createAccessLink()}
      {@attach dismissDialogOnEscape(() => (editorOpen = false))}
    >
      <header class="flex items-center justify-between gap-3">
        <h2 class="text-base font-semibold">
          {editorMode === "edit" ? m.editLink() : m.createAccessLink()}
        </h2>
        <IconButton
          icon={X}
          label={m.close()}
          onclick={() => (editorOpen = false)}
        />
      </header>
      <label class="grid gap-1 text-sm">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.linkLabel()}
        </span>
        <input
          bind:value={draftLabel}
          aria-label={m.linkLabel()}
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>
      <GrantsEditor
        {scopeOptions}
        grants={draftGrants}
        onchange={(next) => (draftGrants = next)}
        minGrants={draftGroups.length ? 0 : 1}
        maxGrants={MAX_LINK_GRANTS}
        initialPreset={editorMode === "create" ? "first" : "custom"}
        disabled={editingLink !== undefined && isExpired(editingLink)}
      />
      {#if canManageGroups && groups.length}
        <fieldset class="grid gap-1.5">
          <legend
            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >
            {m.groups()}
          </legend>
          <div class="flex flex-wrap gap-2">
            {#each groups as group (group.id)}
              <label
                class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs dark:border-neutral-700"
              >
                <input
                  type="checkbox"
                  checked={draftGroups.includes(group.id)}
                  onchange={() => toggleDraftGroup(group.id)}
                  disabled={busy}
                />
                <span>{group.name}</span>
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}
      <label class="grid min-w-0 gap-1 text-sm">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.linkTarget()}
        </span>
        <select
          value={draftIncludesDisplay ? "device" : draftTarget}
          onchange={(event) =>
            (draftTarget = event.currentTarget.value as LinkTarget)}
          disabled={draftIncludesDisplay || busy}
          class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="any">{m.linkTargetAny()}</option>
          <option value="device">{m.linkTargetDevice()}</option>
          <option value="user">{m.linkTargetUser()}</option>
        </select>
      </label>
      {#if editorMode !== "edit"}
        <div class="grid min-w-0 grid-cols-2 gap-3">
          <label class="grid min-w-0 gap-1 text-sm">
            <span
              class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              {m.expires()}
            </span>
            <select
              bind:value={expiryMinutes}
              class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
            >
              <option value="0">{m.neverExpires()}</option>
              <option value="60">{m.oneHour()}</option>
              <option value="1440">{m.oneDay()}</option>
              <option value="10080">{m.oneWeek()}</option>
            </select>
          </label>
          <label class="grid min-w-0 gap-1 text-sm">
            <span
              class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              {m.maxUses()}
            </span>
            <input
              type="number"
              min="1"
              step="1"
              bind:value={maxUses}
              bind:this={maxUsesInput}
              placeholder={m.unlimited()}
              class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>
        </div>
        <label class="grid min-w-0 gap-1 text-sm">
          <span
            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >
            {m.deviceGrantDuration()}
          </span>
          <select
            bind:value={grantDuration}
            class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
          >
            <option value="default">{m.grantDurationDefault()}</option>
            <option value="1440">{m.oneDay()}</option>
            <option value="10080">{m.oneWeek()}</option>
            <option value="43200">{m.thirtyDays()}</option>
            <option value="permanent">{m.permanent()}</option>
          </select>
        </label>
      {/if}
      {#if error}
        <p class="text-sm text-red-700 dark:text-red-300" role="alert">
          {error}
        </p>
      {/if}
      {#if editorMode === "edit"}
        <p class="text-sm text-neutral-600 dark:text-neutral-300">
          {m.linkUpdateFutureOnly()}
        </p>
      {/if}
      <div class="flex justify-end gap-2">
        <Button
          variant="secondary"
          disabled={busy}
          onclick={() => (editorOpen = false)}
        >
          {m.cancel()}
        </Button>
        <Button
          disabled={busy ||
            !draftLabel.trim() ||
            (!draftGrants.some(
              (grant) => optionFor(grant.scope) && grant.rights.length > 0,
            ) &&
              !draftGroups.length) ||
            (!draftGroups.length &&
              draftGrants.some(
                (grant) => optionFor(grant.scope) && !grant.rights.length,
              ))}
          onclick={() => void submitEditor()}
        >
          {editorMode === "edit" ? m.save() : m.create()}
        </Button>
      </div>
    </div>
  </div>
{/if}

{#if revokeTarget}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
  >
    <div
      class="grid w-full max-w-md gap-4 rounded-t-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl"
      role="dialog"
      aria-modal="true"
      aria-label={m.revokeAccessLink()}
      {@attach dismissDialogOnEscape(() => (revokeTarget = undefined))}
    >
      <h2 class="text-base font-semibold">
        {m.confirmRevokeLink({ label: revokeTarget.label })}
      </h2>
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {m.linkRevocationKeepsRights()}
      </p>
      {#if (revokeTarget.redeemedDeviceCount ?? 0) > 0}
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={revokeLinkDevicesToo} />
          <span>{m.alsoRevokeLinkDevices()}</span>
        </label>
      {/if}
      <div class="flex justify-end gap-2">
        <Button
          variant="secondary"
          disabled={busy}
          onclick={() => (revokeTarget = undefined)}
        >
          {m.cancel()}
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onclick={() => void revokeLink()}
        >
          {m.revoke()}
        </Button>
      </div>
    </div>
  </div>
{/if}
