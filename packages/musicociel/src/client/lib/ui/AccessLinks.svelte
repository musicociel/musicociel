<script lang="ts">
  import { tick, untrack } from "svelte";
  import { Copy, QrCode, X } from "@lucide/svelte";
  import QRCode from "qrcode";
  import * as m from "#lib/paraglide/messages.js";
  import { canRemoveAccessGrantedByLink } from "../access-links.js";
  import { buildAccessLinkUrl } from "../session-links.js";
  import { getLocale } from "../paraglide/runtime.js";
  import Button from "./Button.svelte";
  import { dismissDialogOnEscape } from "./dialog-escape.js";
  import IconButton from "./IconButton.svelte";

  interface AccessLink {
    id: string;
    label: string;
    scope: string;
    rights: string[];
    createdBy: string;
    secret?: string;
    created: string;
    expires?: string;
    maxUses?: number;
    uses: number;
    revoked: boolean;
  }

  interface Props {
    scope: string;
    rights: string[];
    deviceId: string;
    serverBaseUrl: string;
    canManage: boolean;
    active?: boolean;
    ended?: boolean;
    refreshVersion?: number;
  }

  let {
    scope,
    rights,
    deviceId,
    serverBaseUrl,
    canManage,
    active = true,
    ended = false,
    refreshVersion = 0,
  }: Props = $props();

  const sessionRights = [
    "view",
    "setSong",
    "setSlide",
    "editPlan",
    "listParticipants",
    "manageRights",
    "share",
  ];
  const serverRights = ["admin", "edit", "createSessions"];
  const initialScope = untrack(() => scope);
  let links = $state<AccessLink[]>([]);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let status = $state("");
  let createOpen = $state(false);
  let revokeTarget = $state<AccessLink>();
  let removeGrantAccess = $state(false);
  let selectedPreset = $state(
    initialScope === "server"
      ? "custom"
      : initialScope.startsWith("library:")
        ? "read"
        : "follow",
  );
  let selectedRights = $state<string[]>(
    initialScope === "server" ? ["edit"] : ["view"],
  );
  let linkLabel = $state(
    initialScope === "server"
      ? m.access()
      : initialScope.startsWith("library:")
        ? m.readPreset()
        : m.followPreset(),
  );
  let expiryMinutes = $state("0");
  let maxUses = $state<number | undefined>();
  let maxUsesInvalid = $state(false);
  let shownQrId = $state("");
  let qrCode = $state("");
  let qrUrl = "";
  let qrRequest = 0;
  let manualCopyId = $state("");
  let manualCopyUrl = $state("");
  let manualCopyInput = $state<HTMLInputElement | null>(null);

  const linkOptions = $derived(
    scope === "server"
      ? serverRights
      : scope.startsWith("library:")
        ? ["view", "edit"]
        : sessionRights,
  );
  const canRemoveGrantAccess = $derived(
    canRemoveAccessGrantedByLink(scope, rights),
  );

  function canRevokeLink(link: AccessLink): boolean {
    return (
      !ended &&
      (canRemoveGrantAccess ||
        link.createdBy === deviceId ||
        Boolean(link.secret))
    );
  }

  function rightLabel(right: string): string {
    switch (right) {
      case "view":
        return m.rightView();
      case "setSong":
        return m.rightSetSong();
      case "setSlide":
        return m.rightSetSlide();
      case "editPlan":
        return m.rightEditPlan();
      case "listParticipants":
        return m.rightListParticipants();
      case "manageRights":
        return m.rightManageRights();
      case "share":
        return m.rightShare();
      case "edit":
        return m.rightEdit();
      case "createSessions":
        return m.rightCreateSessions();
      case "admin":
        return m.rightAdmin();
      default:
        return right;
    }
  }

  function linkUrl(secret: string): string {
    return buildAccessLinkUrl(
      secret,
      location.origin,
      location.hostname,
      serverBaseUrl,
    );
  }

  async function loadLinks() {
    if (!canManage || ended) return;
    loading = true;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/links?scope=${encodeURIComponent(scope)}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Could not load access links");
      links = (await response.json()) as AccessLink[];
      if (
        shownQrId &&
        !links.some((link) => link.id === shownQrId && link.secret)
      ) {
        shownQrId = "";
        qrCode = "";
      }
    } catch {
      error = m.error();
    } finally {
      loading = false;
    }
  }

  function refreshQr(link?: AccessLink): Promise<void> {
    const url = link?.secret ? linkUrl(link.secret) : "";
    if (url === qrUrl) return Promise.resolve();
    qrUrl = url;
    const request = ++qrRequest;
    qrCode = "";
    if (!link?.secret) return Promise.resolve();
    return QRCode.toDataURL(url, {
      margin: 1,
      width: 400,
    })
      .then((code) => {
        if (
          request === qrRequest &&
          shownQrId === link.id &&
          linkUrl(link.secret!) === url
        )
          qrCode = code;
      })
      .catch(() => {
        if (request === qrRequest) error = m.error();
      });
  }

  async function makeQr(link: AccessLink) {
    if (!link.secret) return;
    shownQrId = link.id;
    await refreshQr(link);
  }

  function choosePreset(value: string) {
    selectedPreset = value;
    if (value === "custom") return;
    if (scope === "server") {
      selectedRights = rights.filter((right) => serverRights.includes(right));
      linkLabel = m.access();
      return;
    }
    if (scope.startsWith("library:")) {
      selectedRights = value === "edit" ? ["view", "edit"] : ["view"];
      selectedRights = selectedRights.filter((right) => rights.includes(right));
      linkLabel = value === "edit" ? m.editPreset() : m.readPreset();
      return;
    }
    const presets: Record<string, string[]> = {
      follow: ["view"],
      slides: ["view", "setSlide"],
      songLeader: ["view", "setSong", "setSlide"],
      coLeader: sessionRights,
    };
    selectedRights = (presets[value] ?? ["view"]).filter((right) =>
      rights.includes(right),
    );
    linkLabel =
      value === "follow"
        ? m.followPreset()
        : value === "slides"
          ? m.slidesPreset()
          : value === "songLeader"
            ? m.songLeaderPreset()
            : m.coLeaderPreset();
  }

  function toggleRight(right: string, checked: boolean) {
    selectedRights = checked
      ? [...new Set([...selectedRights, right])]
      : selectedRights.filter((item) => item !== right);
    selectedPreset = "custom";
  }

  function updateMaxUses(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    maxUsesInvalid = input.validity.badInput;
    const value = input.valueAsNumber;
    if (
      error === m.invalidMaxUses() &&
      !maxUsesInvalid &&
      (input.value === "" || (Number.isInteger(value) && value >= 1))
    )
      error = "";
  }

  async function createLink() {
    if (ended || !canManage || !selectedRights.length) return;
    const maxUsesValue = maxUses;
    if (
      maxUsesInvalid ||
      (maxUsesValue !== undefined &&
        (!Number.isInteger(maxUsesValue) || maxUsesValue < 1))
    ) {
      error = m.invalidMaxUses();
      return;
    }
    busy = true;
    error = "";
    status = "";
    try {
      const body = {
        scope,
        rights: selectedRights,
        label: linkLabel.trim() || m.newAccessLink(),
        ...(Number(expiryMinutes) > 0
          ? { expiresInMinutes: Number(expiryMinutes) }
          : {}),
        ...(maxUsesValue !== undefined ? { maxUses: maxUsesValue } : {}),
      };
      const response = await fetch("/api/auth/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("Could not create access link");
      const result = (await response.json()) as {
        link?: AccessLink;
        secret?: string;
      };
      createOpen = false;
      status = m.linkCreated();
      await loadLinks();
      if (result.link?.id) {
        const created = links.find((link) => link.id === result.link?.id);
        if (created) await makeQr(created);
        else if (result.secret) {
          const link = { ...result.link, secret: result.secret };
          await makeQr(link);
        }
      }
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  async function copyLink(link: AccessLink) {
    if (!link.secret) return;
    const url = linkUrl(link.secret);
    manualCopyId = "";
    manualCopyUrl = "";
    error = "";
    status = "";
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard");
      await navigator.clipboard.writeText(url);
      status = m.copied();
      return;
    } catch {
      if (copyWithHiddenTextarea(url)) {
        status = m.copied();
        return;
      }
    }
    manualCopyId = link.id;
    manualCopyUrl = url;
    error = m.copyFailed();
    await tick();
    manualCopyInput?.focus();
    manualCopyInput?.select();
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

  async function revokeLink() {
    if (!revokeTarget || ended) return;
    busy = true;
    error = "";
    status = "";
    try {
      const response = await fetch(
        `/api/auth/links/${encodeURIComponent(revokeTarget.id)}?revokeGrants=${canRemoveGrantAccess && removeGrantAccess ? "1" : "0"}`,
        { method: "DELETE" },
      );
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

  $effect(() => {
    void refreshVersion;
    if (active && canManage && !ended) void loadLinks();
  });

  $effect(() => {
    void refreshQr(links.find((link) => link.id === shownQrId && link.secret));
  });
</script>

<div class="grid min-w-0 gap-3">
  {#if canManage && !ended}
    <Button
      icon={QrCode}
      ariaLabel={m.createAccessLink()}
      title={m.createAccessLink()}
      onclick={() => {
        selectedPreset = scope.startsWith("library:")
          ? "read"
          : scope === "server"
            ? "custom"
            : "follow";
        selectedRights = scope === "server" ? ["edit"] : ["view"];
        linkLabel = scope.startsWith("library:")
          ? m.readPreset()
          : scope === "server"
            ? m.access()
            : m.followPreset();
        expiryMinutes = "0";
        maxUses = undefined;
        maxUsesInvalid = false;
        error = "";
        status = "";
        createOpen = true;
      }}
    >
      <span aria-hidden="true">{m.newLinkShort()}</span>
    </Button>
  {/if}
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">{error}</p>
  {/if}
  {#if status}
    <p class="text-sm text-neutral-600 dark:text-neutral-300" role="status">
      {status}
    </p>
  {/if}
  {#if loading}
    <p class="text-sm text-neutral-500" role="status">{m.loading()}</p>
  {:else if links.length}
    <ul class="grid gap-2">
      {#each links as link (link.id)}
        <li
          class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div class="flex min-w-0 items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="break-words text-sm font-semibold">{link.label}</p>
              <div class="mt-1 flex flex-wrap gap-1">
                {#each link.rights as right (right)}
                  <span
                    class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                  >
                    {rightLabel(right)}
                  </span>
                {/each}
              </div>
              <p class="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                {#if link.maxUses !== undefined}
                  {m.linkUsageLimited({
                    used: link.uses,
                    max: link.maxUses,
                  })}
                {:else if link.uses === 1}
                  {m.linkUsageSingular()}
                  · {m.unlimited()}
                {:else}
                  {m.linkUsagePlural({ count: link.uses })}
                  · {m.unlimited()}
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
            </div>
            {#if canRevokeLink(link)}
              <IconButton
                icon={X}
                label={m.revokeAccessLink()}
                onclick={() => {
                  revokeTarget = link;
                  removeGrantAccess = false;
                }}
              />
            {/if}
          </div>
          <div class="flex flex-wrap gap-2">
            {#if link.secret}
              <Button
                variant="secondary"
                size="sm"
                icon={QrCode}
                ariaLabel={shownQrId === link.id ? m.hideQr() : m.showQr()}
                onclick={() => {
                  if (shownQrId === link.id) {
                    shownQrId = "";
                    qrCode = "";
                  } else void makeQr(link);
                }}
              >
                {shownQrId === link.id ? m.hideQr() : m.showQr()}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={Copy}
                ariaLabel={m.copyAccessLink()}
                title={m.copyAccessLink()}
                onclick={() => void copyLink(link)}
              >
                {m.copy()}
              </Button>
            {/if}
          </div>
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

{#if createOpen}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget) createOpen = false;
    }}
  >
    <div
      class="grid max-h-[90dvh] w-full max-w-lg gap-4 overflow-y-auto rounded-t-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl"
      role="dialog"
      aria-modal="true"
      aria-label={m.createAccessLink()}
      {@attach dismissDialogOnEscape(() => (createOpen = false))}
    >
      <header class="flex items-center justify-between gap-3">
        <h2 class="text-base font-semibold">{m.createAccessLink()}</h2>
        <IconButton
          icon={X}
          label={m.close()}
          onclick={() => (createOpen = false)}
        />
      </header>
      {#if scope.startsWith("library:")}
        <label class="grid gap-1 text-sm">
          <span
            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >
            {m.linkPreset()}
          </span>
          <select
            value={selectedPreset}
            onchange={(event) => choosePreset(event.currentTarget.value)}
            class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
          >
            <option value="read">{m.readPreset()}</option>
            <option value="edit">{m.editPreset()}</option>
            <option value="custom">{m.customPreset()}</option>
          </select>
        </label>
      {:else if scope !== "server"}
        <label class="grid gap-1 text-sm">
          <span
            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >
            {m.linkPreset()}
          </span>
          <select
            value={selectedPreset}
            onchange={(event) => choosePreset(event.currentTarget.value)}
            class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
          >
            <option value="follow">{m.followPreset()}</option>
            <option value="slides">{m.slidesPreset()}</option>
            <option value="songLeader">{m.songLeaderPreset()}</option>
            <option value="coLeader">{m.coLeaderPreset()}</option>
            <option value="custom">{m.customPreset()}</option>
          </select>
        </label>
      {/if}
      <label class="grid gap-1 text-sm">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.linkLabel()}
        </span>
        <input
          bind:value={linkLabel}
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>
      <fieldset class="grid gap-2">
        <legend
          class="text-xs font-semibold uppercase tracking-wide text-neutral-500"
        >
          {m.rights()}
        </legend>
        <div class="grid grid-cols-2 gap-2">
          {#each linkOptions as right (right)}
            <label class="flex min-h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={selectedRights.includes(right)}
                disabled={!rights.includes(right)}
                onchange={(event) =>
                  toggleRight(right, event.currentTarget.checked)}
                class="h-4 w-4 accent-brand-700"
              />
              <span>{rightLabel(right)}</span>
            </label>
          {/each}
        </div>
      </fieldset>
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
            oninput={updateMaxUses}
            bind:value={maxUses}
            placeholder={m.unlimited()}
            class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
          />
        </label>
      </div>
      {#if error}
        <p class="text-sm text-red-700 dark:text-red-300" role="alert">
          {error}
        </p>
      {/if}
      <div class="flex justify-end gap-2">
        <Button
          variant="secondary"
          disabled={busy}
          onclick={() => (createOpen = false)}
        >
          {m.cancel()}
        </Button>
        <Button
          disabled={busy || !selectedRights.length || ended}
          onclick={() => void createLink()}
        >
          {m.create()}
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
      {#if canRemoveGrantAccess}
        <label class="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={removeGrantAccess}
            disabled={ended}
            class="mt-0.5 h-4 w-4 accent-brand-700"
          />
          <span>{m.removeAccessToo()}</span>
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
          disabled={busy || ended}
          onclick={() => void revokeLink()}
        >
          {m.revoke()}
        </Button>
      </div>
    </div>
  </div>
{/if}
