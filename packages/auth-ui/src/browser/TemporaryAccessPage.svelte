<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { ChevronLeft, Clock3, Plus } from "@lucide/svelte";
  import type { ManagedPassInfo } from "@musicociel/auth/client";
  import { authClient, formatAuthUiDateTime, type UiConfig } from "./api";
  import ExpirationInput from "./ExpirationInput.svelte";
  import GrantEditor from "./GrantEditor.svelte";
  import GrantLevelPicker from "./GrantLevelPicker.svelte";
  import ShareLink from "./ShareLink.svelte";
  import { authUiErrorText, isExpired, type Translate } from "./page-utils";

  interface Props {
    config: UiConfig;
    id?: string;
    locale: string;
    t: Translate;
  }

  let { config, id, locale, t }: Props = $props();
  const initialScope = new URLSearchParams(window.location.search).get("scope");

  const pageSize = 20;
  let passes = $state<ManagedPassInfo[]>([]);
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
    new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
  );
  let newLevel = $state<"ordinary" | "admin">("ordinary");
  let newGrants = $state<Array<{ scope: string; roles: string[] }>>([]);

  let pass = $state<ManagedPassInfo | undefined>();
  let editLabel = $state("");
  let editExpiry = $state<string | null>(null);
  let editLevel = $state<"ordinary" | "admin">("ordinary");
  let editGrants = $state<Array<{ scope: string; roles: string[] }>>([]);
  let pendingDelete = $state(false);

  let initializedScope = false;
  $effect(() => {
    if (initializedScope || !initialScope) return;
    initializedScope = true;
    showCreate = true;
    if (!newGrants.some((grant) => grant.scope === initialScope)) {
      newGrants = [...newGrants, { scope: initialScope, roles: [] }];
    }
  });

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
      const result = await authClient.listPasses({
        q: query,
        offset: append ? passes.length : 0,
        limit: pageSize,
      });
      if (request !== listRequest) return;
      passes = append ? [...passes, ...result.items] : result.items;
      total = result.total;
    } catch (cause) {
      if (request === listRequest) fail(cause);
    } finally {
      if (request === listRequest) loading = false;
    }
  }

  function applyPass(item: ManagedPassInfo) {
    pass = item;
    editLabel = item.label;
    editExpiry = item.expires;
    editLevel = item.level ?? "ordinary";
    editGrants = item.grants.map((grant) => ({
      scope: grant.scope,
      roles: [...grant.roles],
    }));
  }

  async function loadDetail() {
    if (!id) return;
    loading = true;
    try {
      const result = await authClient.getPass(id);
      applyPass(result.pass);
    } catch (cause) {
      fail(cause);
    } finally {
      loading = false;
    }
  }

  function minutesUntil(iso: string | null): number {
    return Math.max(
      1,
      Math.round((Date.parse(iso ?? "") - Date.now()) / 60_000),
    );
  }

  async function createPass(event: Event) {
    event.preventDefault();
    if (!newExpiry || newGrants.length === 0) return;
    await run(async () => {
      const result = await authClient.createPass({
        label: newLabel.trim() || t("temporaryAccess"),
        level: newLevel,
        expiresInMinutes: minutesUntil(newExpiry),
        grants: newGrants,
      });
      window.location.href = `/auth/temporary-access/${encodeURIComponent(result.pass.id)}`;
    });
  }

  async function savePass(event?: Event) {
    event?.preventDefault();
    if (!pass || !editExpiry) return;
    const expiry = editExpiry;
    await run(async () => {
      const result = await authClient.updatePass(pass!.id, {
        label: editLabel.trim(),
        level: editLevel,
        ...(expiry ? { expires: expiry } : {}),
        grants: editGrants,
      });
      applyPass(result.pass);
      notice = t("accessUpdated");
    });
  }

  async function setDisabled(disabled: boolean) {
    if (!pass) return;
    await run(async () => {
      const result = await authClient.updatePass(pass!.id, { disabled });
      applyPass(result.pass);
    });
  }

  async function deletePass() {
    if (!pass) return;
    await run(async () => {
      await authClient.deletePass(pass!.id);
      window.location.href = "/auth/temporary-access";
    });
  }

  function passLink(item: ManagedPassInfo): string {
    return item.secret
      ? `${window.location.origin}/auth/join?p=${encodeURIComponent(item.secret)}`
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
          onclick={() => (window.location.href = "/auth/temporary-access")}
        >
          <span class="hidden sm:inline">{t("backToList")}</span>
        </Button>
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-bold tracking-tight">
            {pass?.label ?? t("temporaryAccess")}
          </h1>
          {#if pass}
            <p class="truncate text-sm text-neutral-500 dark:text-neutral-400">
              {t("expiresAt", {
                date: formatAuthUiDateTime(pass.expires, locale),
              })}
            </p>
          {/if}
        </div>
      </div>
      {#if pass}
        <div class="flex gap-1.5">
          {#if pass.disabled}<Badge variant="danger">{t("paused")}</Badge>{/if}
          {#if isExpired(pass.expires)}<Badge variant="danger">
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
          <Clock3 size={22} aria-hidden="true" />
        </div>
        <div>
          <h1 class="text-2xl font-bold tracking-tight">
            {t("temporaryAccess")}
          </h1>
          <p class="text-sm text-neutral-500 dark:text-neutral-400">{total}</p>
        </div>
      </div>
      <Button icon={Plus} onclick={() => (showCreate = !showCreate)}>
        {t("createTemporaryAccess")}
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
        <form class="grid gap-4" onsubmit={createPass}>
          <h2 class="font-semibold">{t("createTemporaryAccess")}</h2>
          <div class="grid gap-3">
            <h3 class="text-sm font-medium">{t("temporaryAccessGrants")}</h3>
            {#if config.isAdmin}<GrantLevelPicker
                bind:value={newLevel}
                {t}
              />{/if}
            <GrantEditor {config} mode="pass" bind:grants={newGrants} {t} />
          </div>
          <ExpirationInput bind:value={newExpiry} {locale} {t} />
          <Field label={t("passLabel")}>
            <input class={inputClass} bind:value={newLabel} required />
          </Field>
          <div>
            <Button
              type="submit"
              disabled={busy ||
                newGrants.length === 0 ||
                newGrants.some((grant) => grant.roles.length === 0) ||
                !newExpiry}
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
      placeholder={t("searchPasses")}
      bind:value={query}
      oninput={() => void loadList()}
    />
    {#if passes.length === 0}
      <Card>
        <div class="grid justify-items-center gap-2 py-8 text-center">
          <Clock3 class="text-neutral-400" size={32} aria-hidden="true" />
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {t("noTemporaryAccess")}
          </p>
        </div>
      </Card>
    {:else}
      <div class="grid gap-2">
        {#each passes as item (item.id)}
          <a
            href={`/auth/temporary-access/${encodeURIComponent(item.id)}`}
            class="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm transition hover:border-brand-300 hover:shadow dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div
              class="grid size-10 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
            >
              <Clock3 size={18} aria-hidden="true" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{item.label}</p>
              <p
                class="truncate text-sm text-neutral-500 dark:text-neutral-400"
              >
                {formatAuthUiDateTime(item.expires, locale)}
              </p>
            </div>
            <div class="flex shrink-0 gap-1.5">
              {#if item.disabled}<Badge variant="danger">
                  {t("paused")}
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
        <span>{t("showingCount", { shown: passes.length, total })}</span>
        {#if passes.length < total}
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
  {:else if pass}
    <div
      class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.75fr)]"
    >
      <div class="grid min-w-0 content-start gap-4">
        {#if passLink(pass)}
          <ShareLink
            value={passLink(pass)}
            {t}
            onCopied={() => (notice = t("copied"))}
            onCopyFailed={() => (error = t("copyFailed"))}
          />
        {/if}
        <Card>
          <form class="grid gap-4" onsubmit={savePass}>
            <h2 class="font-semibold">{t("details")}</h2>
            <Field label={t("passLabel")}>
              <input class={inputClass} bind:value={editLabel} required />
            </Field>
            <ExpirationInput bind:value={editExpiry} {locale} {t} />
            <div class="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>{t("save")}</Button>
              <Button
                variant="secondary"
                disabled={busy}
                onclick={() => void setDisabled(!pass!.disabled)}
              >
                {pass.disabled ? t("resume") : t("pause")}
              </Button>
            </div>
          </form>
        </Card>
      </div>
      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">{t("temporaryAccessGrants")}</h2>
            <Alert>{t("passEditWarning")}</Alert>
            {#if config.isAdmin}<GrantLevelPicker
                bind:value={editLevel}
                {t}
              />{/if}
            <GrantEditor {config} mode="pass" bind:grants={editGrants} {t} />
            <div>
              <Button disabled={busy} onclick={() => void savePass()}>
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

{#if pendingDelete && pass}
  <ConfirmDialog
    title={t("delete")}
    message={t("confirmDeleteNamed", { name: pass.label })}
    confirmLabel={t("delete")}
    cancelLabel={t("cancel")}
    {busy}
    onCancel={() => (pendingDelete = false)}
    onConfirm={() => {
      pendingDelete = false;
      void deletePass();
    }}
  />
{/if}
