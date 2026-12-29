<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { ChevronLeft, MailPlus, Plus } from "@lucide/svelte";
  import type { InviteInfo } from "@musicociel/auth/client";
  import { authClient, formatAuthUiDateTime, type UiConfig } from "./api";
  import ExpirationInput from "./ExpirationInput.svelte";
  import GrantEditor from "./GrantEditor.svelte";
  import GrantLevelPicker from "./GrantLevelPicker.svelte";
  import GroupSelector from "./GroupSelector.svelte";
  import ShareLink from "./ShareLink.svelte";
  import { authUiErrorText, isExpired, type Translate } from "./page-utils";

  interface Props {
    config: UiConfig;
    id?: string;
    locale: string;
    t: Translate;
  }

  let { config, id, locale, t }: Props = $props();

  const pageSize = 20;
  let invites = $state<InviteInfo[]>([]);
  let total = $state(0);
  let query = $state("");
  let listRequest = 0;
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");
  let busy = $state(false);
  let showCreate = $state(false);

  let newLabel = $state("");
  let newExpiry = $state<string | null>(
    new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(),
  );
  let newMaxUses = $state(1);
  let newUnlimited = $state(false);
  let newNoExpiration = $state(false);
  let newLevel = $state<"ordinary" | "admin">("ordinary");
  let newGrants = $state<Array<{ scope: string; roles: string[] }>>([]);
  let newGroups = $state<string[]>([]);

  let invite = $state<InviteInfo | undefined>();
  let editLabel = $state("");
  let editExpiry = $state<string | null>(null);
  let editMaxUses = $state(1);
  let editUnlimited = $state(false);
  let editLevel = $state<"ordinary" | "admin">("ordinary");
  let editGrants = $state<Array<{ scope: string; roles: string[] }>>([]);
  let editGroups = $state<string[]>([]);
  let pendingDelete = $state(false);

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
    const request = ++listRequest;
    try {
      const result = await authClient.listInvites({
        q: query,
        offset: append ? invites.length : 0,
        limit: pageSize,
      });
      if (request !== listRequest) return;
      invites = append ? [...invites, ...result.items] : result.items;
      total = result.total;
    } catch (cause) {
      if (request === listRequest) fail(cause);
    } finally {
      if (request === listRequest) loading = false;
    }
  }

  function applyInvite(item: InviteInfo) {
    invite = item;
    editLabel = item.label;
    editExpiry = item.expires ?? null;
    editMaxUses = item.maxUses ?? 1;
    editUnlimited = item.maxUses === undefined;
    editLevel = item.level ?? "ordinary";
    editGrants = item.grants.map((grant) => ({
      scope: grant.scope,
      roles: [...grant.roles],
    }));
    editGroups = [...item.groups];
  }

  async function loadDetail() {
    if (!id) return;
    loading = true;
    try {
      const result = await authClient.getInvite(id);
      applyInvite(result.invite);
    } catch (cause) {
      fail(cause);
    } finally {
      loading = false;
    }
  }

  function setNewNoExpiration(enabled: boolean) {
    newNoExpiration = enabled;
    newExpiry = enabled
      ? null
      : new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
  }

  $effect(() => {
    if (newExpiry !== null) newNoExpiration = false;
  });

  function minutesUntil(iso: string | null): number | undefined {
    if (!iso) return undefined;
    return Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 60_000));
  }

  async function createInvite(event: Event) {
    event.preventDefault();
    if (newGrants.length === 0 && newGroups.length === 0) return;
    await run(async () => {
      const result = await authClient.createInvite({
        label: newLabel.trim() || t("invites"),
        level: newLevel,
        ...(minutesUntil(newExpiry) !== undefined
          ? { expiresInMinutes: minutesUntil(newExpiry)! }
          : {}),
        ...(newUnlimited ? {} : { maxUses: Math.max(1, newMaxUses) }),
        grants: newGrants,
        groups: newGroups,
      });
      window.location.href = `/auth/invites/${encodeURIComponent(result.invite.id)}`;
    });
  }

  async function saveInvite(event?: Event) {
    event?.preventDefault();
    if (!invite) return;
    await run(async () => {
      const result = await authClient.updateInvite(invite!.id, {
        label: editLabel.trim(),
        level: editLevel,
        expires: editExpiry,
        maxUses: editUnlimited ? null : Math.max(1, editMaxUses),
        grants: editGrants,
        groups: editGroups,
      });
      applyInvite(result.invite);
      notice = t("accessUpdated");
    });
  }

  async function setDisabled(disabled: boolean) {
    if (!invite) return;
    await run(async () => {
      const result = await authClient.updateInvite(invite!.id, { disabled });
      applyInvite(result.invite);
    });
  }

  async function deleteInvite() {
    if (!invite) return;
    await run(async () => {
      await authClient.deleteInvite(invite!.id);
      window.location.href = "/auth/invites";
    });
  }

  function inviteLink(item: InviteInfo): string {
    return item.secret
      ? `${window.location.origin}/auth/join?i=${encodeURIComponent(item.secret)}`
      : "";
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
          onclick={() => (window.location.href = "/auth/invites")}
        >
          <span class="hidden sm:inline">{t("backToList")}</span>
        </Button>
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-bold tracking-tight">
            {invite?.label ?? t("invites")}
          </h1>
          {#if invite}
            <p class="truncate text-sm text-neutral-500 dark:text-neutral-400">
              {t("inviteUsage", {
                uses: invite.uses,
                max: invite.maxUses ?? t("unlimited"),
              })}
            </p>
          {/if}
        </div>
      </div>
      {#if invite}
        <div class="flex gap-1.5">
          {#if invite.disabled}<Badge variant="danger">
              {t("disabled")}
            </Badge>{/if}
          {#if isExpired(invite.expires)}<Badge variant="danger">
              {t("expired")}
            </Badge>{/if}
        </div>
      {/if}
    </div>
  {:else}
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <div
          class="rounded-xl bg-brand-100 p-2 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
        >
          <MailPlus size={22} aria-hidden="true" />
        </div>
        <div>
          <h1 class="text-2xl font-bold tracking-tight">{t("invites")}</h1>
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {total}
            {t("invites").toLowerCase()}
          </p>
        </div>
      </div>
      <Button icon={Plus} onclick={() => (showCreate = !showCreate)}>
        {t("createInvite")}
      </Button>
    </div>
  {/if}

  {#if error}<Alert variant="error">{error}</Alert>{/if}
  {#if notice}<Alert variant="success">{notice}</Alert>{/if}

  {#if loading}
    <div class="grid content-start gap-2">
      {#each [0, 1, 2, 3] as index (index)}
        <div
          class="h-16 animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900"
        ></div>
      {/each}
    </div>
  {:else if !id}
    {#if showCreate}
      <Card>
        <form class="grid gap-4" onsubmit={createInvite}>
          <h2 class="font-semibold">{t("createInvite")}</h2>
          <Field label={t("inviteLabel")}>
            <input class={inputClass} bind:value={newLabel} required />
          </Field>
          <div class="grid gap-3">
            <h3 class="text-sm font-medium">{t("inviteGrants")}</h3>
            {#if config.isAdmin}<GrantLevelPicker
                bind:value={newLevel}
                {t}
              />{/if}
            <GrantEditor {config} mode="invite" bind:grants={newGrants} {t} />
            <h3 class="text-sm font-medium">{t("selectGroups")}</h3>
            <GroupSelector bind:selected={newGroups} {t} />
          </div>
          <div class="grid gap-3 md:grid-cols-2">
            <ExpirationInput bind:value={newExpiry} {locale} {t} />
            <details
              class="grid content-start gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800"
            >
              <summary class="cursor-pointer text-sm font-medium">
                {t("advancedInviteOptions")}
              </summary>
              <div class="mt-3 grid content-start gap-2">
                <label class="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={newNoExpiration}
                    onchange={(event) =>
                      setNewNoExpiration(event.currentTarget.checked)}
                  />
                  {t("noExpiration")}
                </label>
                <Field label={t("maxUses")}>
                  <input
                    class={inputClass}
                    type="number"
                    min="1"
                    bind:value={newMaxUses}
                    disabled={newUnlimited}
                    required={!newUnlimited}
                  />
                </Field>
                <label class="flex items-center gap-2 text-sm">
                  <input type="checkbox" bind:checked={newUnlimited} />
                  {t("unlimited")}
                </label>
              </div>
            </details>
          </div>
          <div>
            <Button
              type="submit"
              disabled={busy ||
                (newGrants.length === 0 && newGroups.length === 0)}
            >
              {t("create")}
            </Button>
          </div>
        </form>
      </Card>
    {/if}
    <input
      class={inputClass}
      type="search"
      placeholder={t("searchInvites")}
      bind:value={query}
      oninput={() => void loadList()}
    />
    {#if invites.length === 0}
      <Card>
        <div class="grid justify-items-center gap-2 py-8 text-center">
          <MailPlus class="text-neutral-400" size={32} aria-hidden="true" />
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {t("noInvites")}
          </p>
        </div>
      </Card>
    {:else}
      <div class="grid content-start gap-2">
        {#each invites as item (item.id)}
          <a
            href={`/auth/invites/${encodeURIComponent(item.id)}`}
            class="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm transition hover:border-brand-300 hover:shadow dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div
              class="grid size-10 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
            >
              <MailPlus size={18} aria-hidden="true" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{item.label}</p>
              <p
                class="truncate text-sm text-neutral-500 dark:text-neutral-400"
              >
                {t("inviteUsage", {
                  uses: item.uses,
                  max: item.maxUses ?? t("unlimited"),
                })}
                {#if item.expires}
                  · {formatAuthUiDateTime(item.expires, locale)}
                {/if}
              </p>
            </div>
            <div class="flex shrink-0 gap-1.5">
              {#if item.disabled}<Badge variant="danger">
                  {t("disabled")}
                </Badge>{/if}
              {#if isExpired(item.expires)}<Badge variant="danger">
                  {t("expired")}
                </Badge>{/if}
            </div>
          </a>
        {/each}
      </div>
      <div
        class="flex items-center justify-between text-sm text-neutral-500 dark:text-neutral-400"
      >
        <span>{t("showingCount", { shown: invites.length, total })}</span>
        {#if invites.length < total}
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
  {:else if invite}
    <div
      class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.75fr)]"
    >
      <div class="grid min-w-0 content-start gap-4">
        {#if inviteLink(invite)}
          <ShareLink
            value={inviteLink(invite)}
            {t}
            onCopied={() => (notice = t("copied"))}
            onCopyFailed={() => (error = t("copyFailed"))}
          />
        {/if}
        <Card>
          <form class="grid gap-4" onsubmit={saveInvite}>
            <h2 class="font-semibold">{t("details")}</h2>
            <Field label={t("inviteLabel")}>
              <input class={inputClass} bind:value={editLabel} required />
            </Field>
            <div class="grid gap-3 md:grid-cols-2">
              <ExpirationInput
                bind:value={editExpiry}
                allowNever
                {locale}
                {t}
              />
              <div class="grid content-start gap-2">
                <Field label={t("maxUses")}>
                  <input
                    class={inputClass}
                    type="number"
                    min="1"
                    bind:value={editMaxUses}
                    disabled={editUnlimited}
                    required={!editUnlimited}
                  />
                </Field>
                <label class="flex items-center gap-2 text-sm">
                  <input type="checkbox" bind:checked={editUnlimited} />
                  {t("unlimited")}
                </label>
              </div>
            </div>
            <div class="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>{t("save")}</Button>
              <Button
                variant="secondary"
                disabled={busy}
                onclick={() => void setDisabled(!invite!.disabled)}
              >
                {invite.disabled ? t("resume") : t("pause")}
              </Button>
            </div>
          </form>
        </Card>
      </div>
      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">{t("inviteGrants")}</h2>
            <p class="text-xs text-neutral-500 dark:text-neutral-400">
              {t("editGrantsFutureRedemptions")}
            </p>
            {#if config.isAdmin}<GrantLevelPicker
                bind:value={editLevel}
                {t}
              />{/if}
            <GrantEditor {config} mode="invite" bind:grants={editGrants} {t} />
            <h3 class="text-sm font-medium">{t("selectGroups")}</h3>
            <GroupSelector bind:selected={editGroups} {t} />
            <div>
              <Button disabled={busy} onclick={() => void saveInvite()}>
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
            <Button
              variant="danger"
              disabled={busy}
              onclick={() => (pendingDelete = true)}
            >
              {t("delete")}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  {/if}
</div>

{#if pendingDelete && invite}
  <ConfirmDialog
    title={t("delete")}
    message={t("confirmDeleteNamed", { name: invite.label })}
    confirmLabel={t("delete")}
    cancelLabel={t("cancel")}
    {busy}
    onCancel={() => (pendingDelete = false)}
    onConfirm={() => {
      pendingDelete = false;
      void deleteInvite();
    }}
  />
{/if}
