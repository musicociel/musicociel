<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { ChevronLeft, MonitorSmartphone, Plus } from "@lucide/svelte";
  import type { GroupInfo, ListedDeviceInfo } from "@musicociel/auth/client";
  import { authClient, type UiConfig } from "./api";
  import ExpirationInput from "./ExpirationInput.svelte";
  import GrantEditor from "./GrantEditor.svelte";
  import GroupSelector from "./GroupSelector.svelte";
  import ShareLink from "./ShareLink.svelte";
  import {
    authUiErrorText,
    saveSubjectGrantDiff,
    type Translate,
  } from "./page-utils";

  interface Props {
    config: UiConfig;
    id?: string;
    locale: string;
    t: Translate;
  }

  let { config, id, locale, t }: Props = $props();

  const pageSize = 20;
  let devices = $state<ListedDeviceInfo[]>([]);
  let total = $state(0);
  let query = $state("");
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");
  let busy = $state(false);
  let showCreate = $state(false);
  let newLabel = $state("");

  let row = $state<ListedDeviceInfo | undefined>();
  let editLabel = $state("");
  let originalGrants = $state<
    Array<{ scope: string; roles: string[]; level: "ordinary" | "admin" }>
  >([]);
  let editedGrants = $state<Array<{ scope: string; roles: string[] }>>([]);
  let groupRows = $state<GroupInfo[]>([]);
  let initialGroupIds = $state<string[]>([]);
  let selectedGroupIds = $state<string[]>([]);
  let pairingExpiry = $state<string | null>(
    new Date(Date.now() + 15 * 60_000).toISOString(),
  );
  let pairingLink = $state("");
  let pendingDelete = $state(false);
  let pendingDisconnect = $state(false);

  function fail(cause: unknown) {
    error = authUiErrorText(t, cause);
  }

  async function run(action: () => Promise<void>) {
    error = "";
    notice = "";
    busy = true;
    try {
      await action();
    } catch (cause) {
      fail(cause);
    } finally {
      busy = false;
    }
  }

  async function loadList(append = false) {
    loading = true;
    try {
      const result = await authClient.listDevices({
        q: query,
        offset: append ? devices.length : 0,
        limit: pageSize,
      });
      devices = append ? [...devices, ...result.items] : result.items;
      total = result.total;
    } catch (cause) {
      fail(cause);
    } finally {
      loading = false;
    }
  }

  async function loadDetail() {
    if (!id) return;
    loading = true;
    try {
      const [loaded, groupsResult] = await Promise.all([
        authClient.getDevice(id),
        authClient.listGroups({ limit: 500 }),
      ]);
      row = loaded;
      editLabel = loaded.device.label;
      originalGrants = loaded.grants.filter(
        (grant) => !grant.scope.startsWith("auth"),
      );
      editedGrants = originalGrants.map((grant) => ({
        scope: grant.scope,
        roles: [...grant.roles],
      }));
      groupRows = groupsResult.items;
      const subject = `device:${loaded.device.id}`;
      initialGroupIds = groupRows
        .filter((group) => group.members.includes(subject))
        .map((group) => group.id);
      selectedGroupIds = [...initialGroupIds];
    } catch (cause) {
      fail(cause);
    } finally {
      loading = false;
    }
  }

  async function createDevice(event: Event) {
    event.preventDefault();
    await run(async () => {
      const result = await authClient.createDevice({ label: newLabel.trim() });
      window.location.href = `/auth/devices/${encodeURIComponent(result.device.id)}`;
    });
  }

  async function saveDevice(event: Event) {
    event.preventDefault();
    if (!row) return;
    await run(async () => {
      const result = await authClient.updateDevice(row!.device.id, {
        label: editLabel.trim(),
      });
      row = { ...row!, device: result.device };
      notice = t("profileSaved");
    });
  }

  async function saveAccess() {
    if (!row) return;
    await run(async () => {
      const subject = `device:${row!.device.id}`;
      await saveSubjectGrantDiff(
        authClient,
        subject,
        originalGrants,
        editedGrants,
      );
      const addMembers = selectedGroupIds.filter(
        (group) => !initialGroupIds.includes(group),
      );
      const removeMembers = initialGroupIds.filter(
        (group) => !selectedGroupIds.includes(group),
      );
      for (const groupId of addMembers) {
        await authClient.updateGroup(groupId, { addMembers: [subject] });
      }
      for (const groupId of removeMembers) {
        await authClient.updateGroup(groupId, { removeMembers: [subject] });
      }
      initialGroupIds = [...selectedGroupIds];
      notice = t("accessUpdated");
      await loadDetail();
    });
  }

  async function generatePairing() {
    if (!row || !pairingExpiry) return;
    const expiry = pairingExpiry;
    await run(async () => {
      const minutes = Math.max(
        1,
        Math.round((Date.parse(expiry) - Date.now()) / 60_000),
      );
      const result = await authClient.createPairing({
        label: row!.device.label,
        reconnectDeviceId: row!.device.id,
        expiresInMinutes: minutes,
      });
      pairingLink = `${window.location.origin}/auth/join?c=${encodeURIComponent(result.pairing.secret)}`;
      notice = t("pairingCreated");
    });
  }

  async function disconnectDevice() {
    if (!row) return;
    await run(async () => {
      await authClient.disconnectDevice(row!.device.id);
      await loadDetail();
    });
  }

  async function deleteDevice() {
    if (!row) return;
    await run(async () => {
      await authClient.deleteDevice(row!.device.id);
      window.location.href = "/auth/devices";
    });
  }

  const initiallyLoad = () => {
    if (id) void loadDetail();
    else void loadList();
  };
  initiallyLoad();
</script>

<div class="grid gap-4">
  {#if id}
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <Button
          variant="ghost"
          size="sm"
          icon={ChevronLeft}
          ariaLabel={t("backToList")}
          onclick={() => (window.location.href = "/auth/devices")}
        >
          <span class="hidden sm:inline">{t("backToList")}</span>
        </Button>
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-bold tracking-tight">
            {row?.device.label ?? t("devices")}
          </h1>
          {#if row}
            <p class="text-sm text-neutral-500">
              {row.device.code || row.device.id}
            </p>
          {/if}
        </div>
      </div>
      {#if row}
        <Badge variant={row.device.paired ? "success" : "neutral"}>
          {row.device.paired ? t("paired") : t("unpaired")}
        </Badge>
      {/if}
    </div>
  {:else}
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <div
          class="rounded-xl bg-brand-100 p-2 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
        >
          <MonitorSmartphone size={22} aria-hidden="true" />
        </div>
        <div>
          <h1 class="text-2xl font-bold tracking-tight">{t("devices")}</h1>
          <p class="text-sm text-neutral-500">
            {total}
            {t("devices").toLowerCase()}
          </p>
        </div>
      </div>
      <Button icon={Plus} onclick={() => (showCreate = !showCreate)}>
        {t("createDevice")}
      </Button>
    </div>
  {/if}

  {#if error}<Alert variant="error">{error}</Alert>{/if}
  {#if notice}<Alert variant="success">{notice}</Alert>{/if}

  {#if loading}
    <div class="grid gap-2">
      {#each [0, 1, 2, 3] as index (index)}
        <div
          class="h-16 animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900"
        ></div>
      {/each}
    </div>
  {:else if !id}
    {#if showCreate}
      <Card>
        <form class="grid gap-3" onsubmit={createDevice}>
          <h2 class="font-semibold">{t("createDevice")}</h2>
          <p class="text-sm text-neutral-500">{t("unpairedDeviceHelp")}</p>
          <Field label={t("deviceLabel")}>
            <input class={inputClass} bind:value={newLabel} required />
          </Field>
          <div>
            <Button type="submit" disabled={busy}>{t("create")}</Button>
          </div>
        </form>
      </Card>
    {/if}
    <input
      class={inputClass}
      type="search"
      placeholder={t("searchDevices")}
      bind:value={query}
      oninput={() => void loadList()}
    />
    {#if devices.length === 0}
      <Card>
        <div class="grid justify-items-center gap-2 py-8 text-center">
          <MonitorSmartphone
            class="text-neutral-400"
            size={32}
            aria-hidden="true"
          />
          <p class="text-sm text-neutral-500">{t("noDevices")}</p>
        </div>
      </Card>
    {:else}
      <div class="grid gap-2">
        {#each devices as item (item.device.id)}
          <a
            href={`/auth/devices/${encodeURIComponent(item.device.id)}`}
            class="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm transition hover:border-brand-300 hover:shadow dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div
              class="grid size-10 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
            >
              <MonitorSmartphone size={18} aria-hidden="true" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{item.device.label}</p>
              <p class="truncate text-sm text-neutral-500">
                {item.device.code || item.device.id}
              </p>
            </div>
            <Badge variant={item.device.paired ? "success" : "neutral"}>
              {item.device.paired ? t("paired") : t("unpaired")}
            </Badge>
          </a>
        {/each}
      </div>
      <div class="flex items-center justify-between text-sm text-neutral-500">
        <span>{t("showingCount", { shown: devices.length, total })}</span>
        {#if devices.length < total}
          <Button
            size="sm"
            variant="secondary"
            onclick={() => void loadList(true)}
          >
            {t("loadMore")}
          </Button>
        {/if}
      </div>
    {/if}
  {:else if row}
    <div
      class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.75fr)]"
    >
      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <form class="grid gap-3" onsubmit={saveDevice}>
            <h2 class="font-semibold">{t("details")}</h2>
            <Field label={t("deviceLabel")}>
              <input class={inputClass} bind:value={editLabel} required />
            </Field>
            <div>
              <Button type="submit" disabled={busy}>{t("save")}</Button>
            </div>
          </form>
        </Card>
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">
              {row.device.paired ? t("reconnectDevice") : t("pairDevice")}
            </h2>
            <ExpirationInput bind:value={pairingExpiry} {locale} {t} />
            <div>
              <Button
                variant="secondary"
                disabled={busy ||
                  !pairingExpiry ||
                  Date.parse(pairingExpiry) <= Date.now()}
                onclick={() => void generatePairing()}
              >
                {t("generatePairingLink")}
              </Button>
            </div>
            {#if pairingLink}
              <ShareLink
                value={pairingLink}
                {t}
                onCopied={() => (notice = t("copied"))}
                onCopyFailed={() => (error = t("copyFailed"))}
              />
            {/if}
          </div>
        </Card>
      </div>
      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">{t("directAccess")}</h2>
            <GrantEditor
              {config}
              mode="device"
              bind:grants={editedGrants}
              {t}
            />
            <h3 class="text-sm font-medium">{t("groupMemberships")}</h3>
            <GroupSelector bind:selected={selectedGroupIds} {t} />
            <div>
              <Button disabled={busy} onclick={() => void saveAccess()}>
                {t("saveAccess")}
              </Button>
            </div>
          </div>
        </Card>
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold text-rose-700 dark:text-rose-300">
              {t("delete")}
            </h2>
            {#if row.device.paired}
              <Button
                variant="secondary"
                disabled={busy}
                onclick={() => (pendingDisconnect = true)}
              >
                {t("disconnectDevice")}
              </Button>
            {/if}
            <Button
              variant="danger"
              disabled={busy}
              onclick={() => (pendingDelete = true)}
            >
              {t("deleteDevice")}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  {/if}
</div>

{#if pendingDelete && row}
  <ConfirmDialog
    title={t("deleteDevice")}
    message={t("confirmDeleteNamed", { name: row.device.label })}
    confirmLabel={t("delete")}
    cancelLabel={t("cancel")}
    {busy}
    onCancel={() => (pendingDelete = false)}
    onConfirm={() => {
      pendingDelete = false;
      void deleteDevice();
    }}
  />
{/if}
{#if pendingDisconnect && row}
  <ConfirmDialog
    title={t("disconnectDevice")}
    message={t("confirmDisconnectDevice", { name: row.device.label })}
    confirmLabel={t("disconnect")}
    cancelLabel={t("cancel")}
    danger={false}
    {busy}
    onCancel={() => (pendingDisconnect = false)}
    onConfirm={() => {
      pendingDisconnect = false;
      void disconnectDevice();
    }}
  />
{/if}
