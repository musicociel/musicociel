<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { ChevronLeft, Plus, UserRound } from "@lucide/svelte";
  import type { AdminUserInfo, GroupInfo } from "@musicociel/auth/client";
  import { authClient, authUiFetch, type UiConfig } from "./api";
  import GrantEditor from "./GrantEditor.svelte";
  import GroupSelector from "./GroupSelector.svelte";
  import PasswordFields from "./PasswordFields.svelte";
  import type { PasswordPolicyInput } from "./password-policy";
  import ShareLink from "./ShareLink.svelte";
  import {
    authUiErrorText,
    entityInitials,
    saveSubjectGrantDiff,
    type Translate,
  } from "./page-utils";

  interface Props {
    config: UiConfig;
    id?: string;
    t: Translate;
  }

  let { config, id, t }: Props = $props();

  const pageSize = 20;
  let users = $state<AdminUserInfo[]>([]);
  let total = $state(0);
  let query = $state("");
  let listRequest = 0;
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");
  let showCreate = $state(false);

  let newUsername = $state("");
  let newName = $state("");
  let newEmail = $state("");
  let newPassword = $state("");
  let newConfirm = $state("");
  let newPasswordValid = $state(false);

  let user = $state<AdminUserInfo | undefined>();
  let editName = $state("");
  let editEmail = $state("");
  let editUsername = $state("");
  let originalGrants = $state<
    Array<{ scope: string; roles: string[]; level: "ordinary" | "admin" }>
  >([]);
  let editedGrants = $state<Array<{ scope: string; roles: string[] }>>([]);
  let groupRows = $state<GroupInfo[]>([]);
  let initialGroupIds = $state<string[]>([]);
  let selectedGroupIds = $state<string[]>([]);
  let resetLink = $state("");
  let adminPassword = $state("");
  let adminConfirm = $state("");
  let adminPasswordValid = $state(false);
  let pendingDelete = $state(false);
  let pendingPasswordDelete = $state(false);
  let busy = $state(false);

  const initialPolicy = (): PasswordPolicyInput =>
    config.passwordPolicy ?? {
      minLength: 8,
      requireLowercase: false,
      requireUppercase: false,
      requireDigit: false,
      requireSymbol: false,
    };
  let policy = $state<PasswordPolicyInput>(initialPolicy());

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
      const result = await authClient.listUsers({
        q: query,
        offset: append ? users.length : 0,
        limit: pageSize,
      });
      if (request !== listRequest) return;
      users = append ? [...users, ...result.items] : result.items;
      total = result.total;
    } catch (cause) {
      if (request === listRequest) fail(cause);
    } finally {
      if (request === listRequest) loading = false;
    }
  }

  async function loadDetail() {
    if (!id) return;
    loading = true;
    try {
      const [loadedUser, groupsResult] = await Promise.all([
        authClient.getUser(id),
        authClient.listGroups({ limit: 500 }),
      ]);
      user = loadedUser;
      editName = loadedUser.name;
      editEmail = loadedUser.email ?? "";
      editUsername = loadedUser.localUsername ?? "";
      originalGrants = loadedUser.grants.map((grant) => ({
        scope: grant.scope,
        roles: [...grant.roles],
        level: grant.level,
      }));
      editedGrants = originalGrants.map((grant) => ({
        scope: grant.scope,
        roles: [...grant.roles],
      }));
      groupRows = groupsResult.items;
      const subject = `user:${loadedUser.id}`;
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

  async function createUser(event: Event) {
    event.preventDefault();
    if (newPassword && !newPasswordValid) return;
    await run(async () => {
      await authClient.createUser({
        username: newUsername.trim(),
        name: newName.trim() || newUsername.trim(),
        ...(newEmail.trim() ? { email: newEmail.trim() } : {}),
        ...(newPassword ? { password: newPassword } : {}),
      });
      newUsername = "";
      newName = "";
      newEmail = "";
      newPassword = "";
      newConfirm = "";
      showCreate = false;
      await loadList();
    });
  }

  async function saveProfile(event: Event) {
    event.preventDefault();
    if (!user) return;
    await run(async () => {
      const updated = await authClient.updateUser(user!.id, {
        name: editName.trim(),
        email: editEmail.trim() || null,
        ...(editUsername.trim() ? { localUsername: editUsername.trim() } : {}),
      });
      user = updated;
      notice = updated.emailVerificationSent
        ? t("verificationSent")
        : t("profileSaved");
    });
  }

  async function setDisabled(disabled: boolean) {
    if (!user) return;
    await run(async () => {
      user = await authClient.updateUser(user!.id, { disabled });
    });
  }

  async function saveAccess() {
    if (!user) return;
    await run(async () => {
      const subject = `user:${user!.id}`;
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

  async function createResetLink() {
    if (!user) return;
    await run(async () => {
      const result = await authClient.createUserPasswordResetLink(user!.id);
      resetLink = result.url;
      notice = t("passwordLinkCreated");
    });
  }

  async function sendResetEmail() {
    if (!user) return;
    await run(async () => {
      await authClient.sendUserPasswordResetEmail(user!.id);
      notice = t("passwordResetEmailSent");
    });
  }

  async function setPassword(event: Event) {
    event.preventDefault();
    if (!user || !adminPasswordValid) return;
    await run(async () => {
      user = await authClient.updateUser(user!.id, {
        password: adminPassword,
      });
      adminPassword = "";
      adminConfirm = "";
      notice = t("passwordUpdated");
    });
  }

  async function deleteUser() {
    if (!user) return;
    await run(async () => {
      await authClient.deleteUser(user!.id);
      window.location.href = "/auth/users";
    });
  }

  async function deletePassword() {
    if (!user) return;
    await run(async () => {
      user = await authClient.deleteUserPassword(user!.id);
      notice = t("passwordDeleted");
    });
  }

  async function savePolicy(event: Event) {
    event.preventDefault();
    await run(async () => {
      const response = await authUiFetch("/api/auth/ui/password-policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passwordPolicy: policy }),
      });
      if (!response.ok) throw new Error("request_failed");
      const body = (await response.json()) as {
        passwordPolicy: PasswordPolicyInput;
      };
      policy = body.passwordPolicy;
      notice = t("passwordPolicySaved");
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
          onclick={() => (window.location.href = "/auth/users")}
        >
          <span class="hidden sm:inline">{t("backToList")}</span>
        </Button>
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-bold tracking-tight">
            {user?.name ?? t("users")}
          </h1>
          {#if user}
            <p class="truncate text-sm text-neutral-500 dark:text-neutral-400">
              {user.localUsername ?? user.email ?? user.id}
            </p>
          {/if}
        </div>
      </div>
      {#if user}
        <Badge variant={user.disabled ? "danger" : "success"}>
          {user.disabled ? t("disabled") : t("enabled")}
        </Badge>
      {/if}
    </div>
  {:else}
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <div
          class="rounded-xl bg-brand-100 p-2 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
        >
          <UserRound size={22} aria-hidden="true" />
        </div>
        <div>
          <h1 class="text-2xl font-bold tracking-tight">{t("users")}</h1>
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {total}
            {t("users").toLowerCase()}
          </p>
        </div>
      </div>
      <Button icon={Plus} onclick={() => (showCreate = !showCreate)}>
        {t("createUser")}
      </Button>
    </div>
  {/if}

  {#if error}<Alert variant="error">{error}</Alert>{/if}
  {#if notice}<Alert variant="success">{notice}</Alert>{/if}

  {#if loading}
    <div class="grid gap-2" aria-label={t("loading")}>
      {#each [0, 1, 2, 3] as index (index)}
        <div
          class="h-16 animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900"
        ></div>
      {/each}
    </div>
  {:else if !id}
    {#if showCreate}
      <Card>
        <form class="grid gap-3" onsubmit={createUser}>
          <h2 class="font-semibold">{t("createUser")}</h2>
          <div class="grid gap-3 md:grid-cols-2">
            <Field label={t("username")}>
              <input class={inputClass} bind:value={newUsername} required />
            </Field>
            <Field label={t("displayName")}>
              <input class={inputClass} bind:value={newName} />
            </Field>
            <Field label={t("email")}>
              <input class={inputClass} type="email" bind:value={newEmail} />
            </Field>
          </div>
          <PasswordFields
            bind:password={newPassword}
            bind:confirm={newConfirm}
            bind:valid={newPasswordValid}
            policy={config.passwordPolicy}
            required={false}
            {t}
          />
          <div class="flex gap-2">
            <Button
              type="submit"
              disabled={busy || (Boolean(newPassword) && !newPasswordValid)}
            >
              {t("create")}
            </Button>
            <Button variant="secondary" onclick={() => (showCreate = false)}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      </Card>
    {/if}

    <input
      class={inputClass}
      type="search"
      placeholder={t("searchUsers")}
      bind:value={query}
      oninput={() => void loadList()}
    />

    {#if users.length === 0}
      <Card>
        <div class="grid justify-items-center gap-2 py-8 text-center">
          <UserRound class="text-neutral-400" size={32} aria-hidden="true" />
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {t("noUsers")}
          </p>
        </div>
      </Card>
    {:else}
      <div class="grid gap-2">
        {#each users as item (item.id)}
          <a
            href={`/auth/users/${encodeURIComponent(item.id)}`}
            class="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm transition hover:border-brand-300 hover:shadow dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div
              class="grid size-10 shrink-0 place-items-center rounded-full bg-brand-100 text-sm font-bold text-brand-800 dark:bg-brand-950 dark:text-brand-100"
            >
              {entityInitials(item.name)}
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{item.name}</p>
              <p
                class="truncate text-sm text-neutral-500 dark:text-neutral-400"
              >
                {item.localUsername ?? item.email ?? item.id}
              </p>
            </div>
            <div class="flex shrink-0 gap-1.5">
              {#if item.disabled}<Badge variant="danger">
                  {t("disabled")}
                </Badge>{/if}
              {#if item.email && item.emailVerified !== true}
                <Badge>{t("emailNotVerified")}</Badge>
              {/if}
            </div>
          </a>
        {/each}
      </div>
      <div
        class="flex items-center justify-between text-sm text-neutral-500 dark:text-neutral-400"
      >
        <span>{t("showingCount", { shown: users.length, total })}</span>
        {#if users.length < total}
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

    <Card>
      <details class="grid gap-3">
        <summary class="cursor-pointer font-semibold">
          {t("passwordPolicy")}
        </summary>
        <form class="mt-3 grid gap-3" onsubmit={savePolicy}>
          <Field label={t("minimumLength")}>
            <input
              class={inputClass}
              type="number"
              min="1"
              max="128"
              bind:value={policy.minLength}
              required
            />
          </Field>
          <div class="grid gap-2 text-sm">
            <label class="flex items-center gap-2">
              <input type="checkbox" bind:checked={policy.requireLowercase} />
              {t("requireLowercase")}
            </label>
            <label class="flex items-center gap-2">
              <input type="checkbox" bind:checked={policy.requireUppercase} />
              {t("requireUppercase")}
            </label>
            <label class="flex items-center gap-2">
              <input type="checkbox" bind:checked={policy.requireDigit} />
              {t("requireDigit")}
            </label>
            <label class="flex items-center gap-2">
              <input type="checkbox" bind:checked={policy.requireSymbol} />
              {t("requireSymbol")}
            </label>
          </div>
          <div><Button type="submit" disabled={busy}>{t("save")}</Button></div>
        </form>
      </details>
    </Card>
  {:else if user}
    <div
      class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.75fr)]"
    >
      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <form class="grid gap-3" onsubmit={saveProfile}>
            <h2 class="font-semibold">{t("profile")}</h2>
            <div class="grid gap-3 md:grid-cols-2">
              <Field label={t("displayName")}>
                <input class={inputClass} bind:value={editName} required />
              </Field>
              <Field label={t("username")}>
                <input
                  class={inputClass}
                  bind:value={editUsername}
                  autocomplete="off"
                />
              </Field>
              <Field label={t("email")}>
                <input class={inputClass} type="email" bind:value={editEmail} />
              </Field>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy}>{t("saveProfile")}</Button>
              <Button
                variant="secondary"
                disabled={busy}
                onclick={() => void setDisabled(!user!.disabled)}
              >
                {user.disabled ? t("resume") : t("pause")}
              </Button>
            </div>
          </form>
        </Card>

        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">{t("authenticationMethods")}</h2>
            <div class="flex flex-wrap gap-2" aria-label={t("localPassword")}>
              <Badge variant={user.hasPassword ? "success" : "neutral"}>
                {user.hasPassword ? t("passwordSet") : t("noPasswordSet")}
              </Badge>
              <Badge variant={user.canUseLocalPassword ? "success" : "danger"}>
                {user.canUseLocalPassword
                  ? t("passwordSignInAllowed")
                  : t("passwordSignInNotAllowed")}
              </Badge>
            </div>
            <div class="flex flex-wrap gap-2">
              {#if config.passwordResetAvailable && user.emailVerified === true}
                <Button
                  variant="secondary"
                  disabled={busy}
                  onclick={() => void sendResetEmail()}
                >
                  {t("sendResetLink")}
                </Button>
              {/if}
              <Button
                variant="secondary"
                disabled={busy}
                onclick={() => void createResetLink()}
              >
                {t("createPasswordLink")}
              </Button>
              {#if user.hasPassword}
                <Button
                  variant="danger"
                  disabled={busy}
                  onclick={() => (pendingPasswordDelete = true)}
                >
                  {t("deletePassword")}
                </Button>
              {/if}
            </div>
            {#if resetLink}
              <div class="grid gap-2">
                <h3 class="text-sm font-medium">{t("resetPasswordLink")}</h3>
                <ShareLink
                  value={resetLink}
                  {t}
                  onCopied={() => (notice = t("copied"))}
                  onCopyFailed={() => (error = t("copyFailed"))}
                />
              </div>
            {/if}
            {#if config.providers.length > 0}
              <div class="grid gap-2">
                <h3 class="text-sm font-medium">{t("linkedIdentities")}</h3>
                {#if user.identities.length === 0}
                  <p class="text-sm text-neutral-500 dark:text-neutral-400">
                    {t("noLinkedIdentities")}
                  </p>
                {:else}
                  <ul class="grid gap-1 text-sm">
                    {#each user.identities as identity (`${identity.provider}:${identity.subject}`)}
                      <li
                        class="rounded-lg bg-neutral-50 px-3 py-2 dark:bg-neutral-800"
                      >
                        {identity.provider} · {identity.username ??
                          identity.email ??
                          identity.subject}
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
            {/if}
            <details
              class="rounded-xl border border-neutral-200 p-3 dark:border-neutral-800"
            >
              <summary class="cursor-pointer text-sm font-medium">
                {t("setNewPassword")}
              </summary>
              <form class="mt-3 grid gap-3" onsubmit={setPassword}>
                <PasswordFields
                  bind:password={adminPassword}
                  bind:confirm={adminConfirm}
                  bind:valid={adminPasswordValid}
                  policy={config.passwordPolicy}
                  {t}
                />
                <div>
                  <Button type="submit" disabled={!adminPasswordValid || busy}>
                    {t("savePassword")}
                  </Button>
                </div>
              </form>
            </details>
          </div>
        </Card>
      </div>

      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">{t("directAccess")}</h2>
            <GrantEditor {config} bind:grants={editedGrants} {t} />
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

{#if pendingPasswordDelete && user}
  <ConfirmDialog
    title={t("deletePassword")}
    message={t("confirmDeletePassword", { name: user.name })}
    confirmLabel={t("deletePassword")}
    cancelLabel={t("cancel")}
    {busy}
    onCancel={() => (pendingPasswordDelete = false)}
    onConfirm={() => {
      pendingPasswordDelete = false;
      void deletePassword();
    }}
  />
{/if}

{#if pendingDelete && user}
  <ConfirmDialog
    title={t("delete")}
    message={t("confirmDeleteNamed", { name: user.name })}
    confirmLabel={t("delete")}
    cancelLabel={t("cancel")}
    {busy}
    onCancel={() => (pendingDelete = false)}
    onConfirm={() => {
      pendingDelete = false;
      void deleteUser();
    }}
  />
{/if}
