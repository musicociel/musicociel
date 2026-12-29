<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { authClient, formatAuthUiDate, type UiConfig } from "./api";
  import ShareLink from "./ShareLink.svelte";
  import SubjectPicker from "./SubjectPicker.svelte";
  import type {
    AccountUserInfo,
    DeviceInfo,
    GroupInfo,
    InviteInfo,
    ManagedPassInfo,
  } from "@musicociel/auth/client";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    config: UiConfig;
    locale: string;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let { config, locale, t }: Props = $props();

  let tab = $state<"users" | "groups" | "invites" | "passes" | "devices">(
    "users",
  );
  let error = $state("");
  let notice = $state("");

  let users = $state<AccountUserInfo[]>([]);
  let userQuery = $state("");
  const pageSize = 20;
  let totals = $state({
    users: 0,
    groups: 0,
    invites: 0,
    passes: 0,
    devices: 0,
  });
  let listQueries = $state({
    groups: "",
    invites: "",
    passes: "",
    devices: "",
  });
  let newUsername = $state("");
  let newName = $state("");
  let newEmail = $state("");
  let newPassword = $state("");

  let groups = $state<GroupInfo[]>([]);
  let groupName = $state("");
  let memberInputs = $state<Record<string, string>>({});
  let memberNames = $state<Record<string, string>>({});

  let invites = $state<InviteInfo[]>([]);
  let inviteLink = $state("");

  let passes = $state<ManagedPassInfo[]>([]);
  let passLink = $state("");

  let devices = $state<Array<{ device: DeviceInfo; grants: unknown[] }>>([]);
  let pairingLink = $state("");
  let entityLabel = $state("");
  let passMinutes = $state(720);
  let passwordLinks = $state<Record<string, string>>({});
  let selectedTemplateGroups = $state<Record<string, boolean>>({});
  let templateLevel = $state<"ordinary" | "admin">("ordinary");

  let grantSelections = $state<Record<string, boolean>>({});
  let pendingDelete = $state<
    | {
        title: string;
        message: string;
        action: () => Promise<void>;
      }
    | undefined
  >();
  let deleteBusy = $state(false);

  function askDelete(name: string, action: () => Promise<void>) {
    pendingDelete = {
      title: t("delete"),
      message: t("confirmDeleteNamed", { name }),
      action,
    };
  }

  async function confirmPendingDelete() {
    const pending = pendingDelete;
    if (!pending) return;
    deleteBusy = true;
    await run(pending.action);
    deleteBusy = false;
    if (!error) pendingDelete = undefined;
  }

  function errorText(cause: unknown): string {
    const code = cause instanceof Error ? cause.message : "";
    if (code === "forbidden") return t("forbidden");
    return code ? `${t("requestFailed")} (${code})` : t("requestFailed");
  }

  async function run(action: () => Promise<void>) {
    error = "";
    notice = "";
    try {
      await action();
    } catch (cause) {
      error = errorText(cause);
    }
  }

  function templateRoles(scope: (typeof config.scopes)[number]) {
    if (tab === "passes") return scope.roles.filter((role) => role.passAllowed);
    if (tab === "devices")
      return scope.roles.filter((role) => role.deviceAllowed);
    return scope.roles;
  }

  function hasTemplateRoles(scope: (typeof config.scopes)[number]) {
    return templateRoles(scope).length > 0;
  }

  function selectedGrants() {
    const grants: Array<{ scope: string; roles: string[] }> = [];
    for (const scope of config.scopes) {
      const roles = templateRoles(scope)
        .filter((role) => grantSelections[`${scope.scope}\0${role.role}`])
        .map((role) => role.role);
      if (roles.length) grants.push({ scope: scope.scope, roles });
    }
    return grants;
  }

  function chosenTemplateGroups(): string[] {
    return groups
      .filter((group) => selectedTemplateGroups[group.id])
      .map((group) => group.id);
  }

  async function loadUsers(append = false) {
    const result = await authClient.listUsers({
      q: userQuery,
      offset: append ? users.length : 0,
      limit: pageSize,
    });
    users = append ? [...users, ...result.items] : result.items;
    totals.users = result.total;
  }
  async function loadGroups(append = false) {
    const result = await authClient.listGroups({
      q: listQueries.groups,
      offset: append ? groups.length : 0,
      limit: pageSize,
    });
    groups = append ? [...groups, ...result.items] : result.items;
    totals.groups = result.total;
    memberInputs = {
      ...memberInputs,
      ...Object.fromEntries(
        result.items.map((group) => [group.id, memberInputs[group.id] ?? ""]),
      ),
    };
    const subjects = [...new Set(groups.flatMap((group) => group.members))];
    if (subjects.length > 0) {
      const resolved = await authClient.directory({
        subjects: subjects.join(","),
        limit: 200,
      });
      memberNames = {
        ...memberNames,
        ...Object.fromEntries(
          resolved.items.map((entry) => [entry.subject, entry.name]),
        ),
      };
    }
  }
  async function loadInvites(append = false) {
    const result = await authClient.listInvites({
      q: listQueries.invites,
      offset: append ? invites.length : 0,
      limit: pageSize,
    });
    invites = append ? [...invites, ...result.items] : result.items;
    totals.invites = result.total;
  }
  async function loadPasses(append = false) {
    const result = await authClient.listPasses({
      q: listQueries.passes,
      offset: append ? passes.length : 0,
      limit: pageSize,
    });
    passes = append ? [...passes, ...result.items] : result.items;
    totals.passes = result.total;
  }
  async function loadDevices(append = false) {
    const result = await authClient.listDevices({
      q: listQueries.devices,
      offset: append ? devices.length : 0,
      limit: pageSize,
    });
    devices = append ? [...devices, ...result.items] : result.items;
    totals.devices = result.total;
  }

  function loadTab() {
    if (tab === "users") void run(loadUsers);
    if (tab === "groups") void run(loadGroups);
    if (tab === "invites")
      void run(async () => {
        await Promise.all([loadInvites(), loadGroups()]);
      });
    if (tab === "passes") void run(loadPasses);
    if (tab === "devices")
      void run(async () => {
        await Promise.all([loadDevices(), loadGroups()]);
      });
  }

  async function createUser(event: Event) {
    event.preventDefault();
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
      await loadUsers();
    });
  }

  async function setUserDisabled(user: AccountUserInfo, disabled: boolean) {
    await run(async () => {
      await authClient.updateUser(user.id, { disabled });
      await loadUsers();
    });
  }

  async function deleteUser(id: string) {
    await run(async () => {
      await authClient.deleteUser(id);
      await loadUsers();
    });
  }

  async function createPasswordLink(user: AccountUserInfo) {
    await run(async () => {
      const result = await authClient.createUserPasswordResetLink(user.id);
      passwordLinks = { ...passwordLinks, [user.id]: result.url };
    });
  }

  async function sendPasswordResetEmail(user: AccountUserInfo) {
    await run(async () => {
      await authClient.sendUserPasswordResetEmail(user.id);
      notice = t("passwordResetEmailSent");
    });
  }

  async function createGroup(event: Event) {
    event.preventDefault();
    await run(async () => {
      await authClient.createGroup(groupName.trim());
      groupName = "";
      await loadGroups();
    });
  }

  async function deleteGroup(id: string) {
    await run(async () => {
      await authClient.deleteGroup(id);
      await loadGroups();
    });
  }

  async function addMember(group: GroupInfo) {
    const subject = (memberInputs[group.id] ?? "").trim();
    if (!subject) return;
    await run(async () => {
      await authClient.updateGroup(group.id, { addMembers: [subject] });
      memberInputs[group.id] = "";
      await loadGroups();
    });
  }

  async function removeMember(group: GroupInfo, subject: string) {
    await run(async () => {
      await authClient.updateGroup(group.id, { removeMembers: [subject] });
      await loadGroups();
    });
  }

  async function createInvite(event: Event) {
    event.preventDefault();
    await run(async () => {
      const result = await authClient.createInvite({
        label: entityLabel.trim() || t("invites"),
        level: templateLevel,
        grants: selectedGrants(),
        groups: chosenTemplateGroups(),
      });
      selectedTemplateGroups = {};
      const secret = result.invite.secret ?? "";
      inviteLink = `${window.location.origin}/auth/join?i=${encodeURIComponent(secret)}`;
      entityLabel = "";
      await loadInvites();
    });
  }

  async function deleteInvite(id: string) {
    await run(async () => {
      await authClient.deleteInvite(id);
      await loadInvites();
    });
  }

  async function createPass(event: Event) {
    event.preventDefault();
    await run(async () => {
      const result = await authClient.createPass({
        label: entityLabel.trim() || t("guestPasses"),
        level: templateLevel,
        expiresInMinutes: passMinutes,
        grants: selectedGrants(),
      });
      const secret = result.pass.secret ?? "";
      passLink = `${window.location.origin}/auth/join?p=${encodeURIComponent(secret)}`;
      entityLabel = "";
      await loadPasses();
    });
  }

  async function setPassDisabled(pass: ManagedPassInfo, disabled: boolean) {
    await run(async () => {
      await authClient.updatePass(pass.id, { disabled });
      await loadPasses();
    });
  }

  async function deletePass(id: string) {
    await run(async () => {
      await authClient.deletePass(id);
      await loadPasses();
    });
  }

  async function createPairing(event: Event) {
    event.preventDefault();
    await run(async () => {
      const result = await authClient.createPairing({
        label: entityLabel.trim() || t("devices"),
        level: templateLevel,
        grants: selectedGrants(),
        groups: chosenTemplateGroups(),
      });
      selectedTemplateGroups = {};
      const secret = result.pairing.secret;
      pairingLink = `${window.location.origin}/auth/join?c=${encodeURIComponent(secret)}`;
      entityLabel = "";
      await loadDevices();
    });
  }

  async function reconnectDevice(row: { device: DeviceInfo }) {
    await run(async () => {
      pairingLink = "";
      const result = await authClient.createPairing({
        label: row.device.label,
        reconnectDeviceId: row.device.id,
      });
      pairingLink = `${window.location.origin}/auth/join?c=${encodeURIComponent(result.pairing.secret)}`;
    });
  }

  async function deleteDevice(id: string) {
    await run(async () => {
      await authClient.deleteDevice(id);
      await loadDevices();
    });
  }

  $effect(loadTab);
</script>

<Card>
  <div class="grid gap-4">
    <div
      class="flex flex-wrap gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-800"
    >
      {#each [["users", t("users")], ["groups", t("groups")], ["invites", t("invites")], ["passes", t("guestPasses")], ["devices", t("devices")]] as [id, label] (id)}
        <button
          type="button"
          class={`rounded-md px-3 py-2 text-sm font-medium ${tab === id ? "bg-white shadow-sm dark:bg-neutral-950" : ""}`}
          aria-pressed={tab === id}
          onclick={() => {
            tab = id as typeof tab;
            loadTab();
          }}
        >
          {label}
        </button>
      {/each}
    </div>

    {#if error}<Alert variant="error">{error}</Alert>{/if}
    {#if notice}<Alert variant="success">{notice}</Alert>{/if}

    {#if tab === "users"}
      <div class="grid gap-4">
        <form
          class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
          onsubmit={createUser}
        >
          <h3 class="font-medium">{t("users")}</h3>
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
            <Field label={t("password")}>
              <input
                class={inputClass}
                type="password"
                bind:value={newPassword}
                minlength="8"
              />
            </Field>
          </div>
          <div>
            <Button variant="secondary" type="submit">{t("create")}</Button>
          </div>
        </form>
        <div class="flex gap-2">
          <input
            class={`${inputClass} flex-1`}
            type="search"
            bind:value={userQuery}
            oninput={() => void run(loadUsers)}
            placeholder={t("searchUsers")}
          />
        </div>
        <ul class="grid gap-2">
          {#each users as user (user.id)}
            <li
              class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <div class="min-w-0">
                <p class="truncate font-medium">{user.name}</p>
                <p class="truncate text-xs text-neutral-500">
                  {user.localUsername ?? user.email ?? user.id}
                </p>
              </div>
              <div class="flex gap-2">
                {#if user.disabled}<Badge>{t("disabled")}</Badge>{/if}
                {#if user.email && user.emailVerified !== true}
                  <Badge>{t("emailNotVerified")}</Badge>
                {/if}
                {#if config.passwordResetAvailable && user.emailVerified === true}
                  <Button
                    size="sm"
                    variant="secondary"
                    onclick={() => void sendPasswordResetEmail(user)}
                  >
                    {t("sendResetLink")}
                  </Button>
                {/if}
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() => void createPasswordLink(user)}
                >
                  {t("createPasswordLink")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() => void setUserDisabled(user, !user.disabled)}
                >
                  {user.disabled ? t("resume") : t("pause")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onclick={() =>
                    askDelete(user.name, () => deleteUser(user.id))}
                >
                  {t("delete")}
                </Button>
              </div>
              {#if passwordLinks[user.id]}
                <div class="basis-full">
                  <ShareLink
                    value={passwordLinks[user.id]}
                    {t}
                    onCopied={() => (notice = t("copied"))}
                    onCopyFailed={() => (error = t("copyFailed"))}
                  />
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        <div
          class="flex items-center justify-between gap-2 text-sm text-neutral-500"
        >
          <span>
            {t("showingCount", { shown: users.length, total: totals.users })}
          </span>
          {#if users.length < totals.users}
            <Button
              size="sm"
              variant="secondary"
              onclick={() => void run(() => loadUsers(true))}
            >
              {t("loadMore")}
            </Button>
          {/if}
        </div>
      </div>
    {:else if tab === "groups"}
      <div class="grid gap-4">
        <form class="flex gap-2" onsubmit={createGroup}>
          <input
            class={`${inputClass} flex-1`}
            placeholder={t("groupName")}
            bind:value={groupName}
            required
          />
          <Button variant="secondary" type="submit">{t("newGroup")}</Button>
        </form>
        <input
          class={inputClass}
          type="search"
          placeholder={t("searchGroups")}
          bind:value={listQueries.groups}
          oninput={() => void run(() => loadGroups())}
        />
        <div class="grid gap-3">
          {#each groups as group (group.id)}
            <article
              class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <h3 class="font-medium">{group.name}</h3>
              <div class="flex flex-wrap gap-2">
                {#each group.members as subject (subject)}
                  <Badge>
                    <span>{memberNames[subject] ?? subject}</span>
                    <button
                      type="button"
                      class="ml-1"
                      onclick={() => void removeMember(group, subject)}
                    >
                      ×
                    </button>
                  </Badge>
                {/each}
              </div>
              <div class="flex gap-2">
                <SubjectPicker
                  label={t("addMember")}
                  bind:selectedSubject={memberInputs[group.id]}
                  onSelect={() => undefined}
                  {t}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() => void addMember(group)}
                >
                  {t("addMember")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onclick={() =>
                    askDelete(group.name, () => deleteGroup(group.id))}
                >
                  {t("delete")}
                </Button>
              </div>
            </article>
          {/each}
        </div>
        <div
          class="flex items-center justify-between gap-2 text-sm text-neutral-500"
        >
          <span>
            {t("showingCount", { shown: groups.length, total: totals.groups })}
          </span>
          {#if groups.length < totals.groups}
            <Button
              size="sm"
              variant="secondary"
              onclick={() => void run(() => loadGroups(true))}
            >
              {t("loadMore")}
            </Button>
          {/if}
        </div>
      </div>
    {:else if tab === "invites" || tab === "passes" || tab === "devices"}
      <div class="grid gap-4">
        <form
          class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
          onsubmit={tab === "invites"
            ? createInvite
            : tab === "passes"
              ? createPass
              : createPairing}
        >
          <Field
            label={tab === "invites"
              ? t("inviteLabel")
              : tab === "passes"
                ? t("passLabel")
                : t("deviceLabel")}
          >
            <input class={inputClass} bind:value={entityLabel} />
          </Field>
          {#if tab === "passes"}
            <Field label={t("expiresInMinutes")}>
              <input
                class={inputClass}
                type="number"
                min="1"
                bind:value={passMinutes}
                required
              />
            </Field>
          {/if}
          {#if tab !== "passes" && groups.length > 0}
            <fieldset
              class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <legend class="px-1 text-sm font-medium">{t("groups")}</legend>
              <div class="flex flex-wrap gap-3">
                {#each groups as group (group.id)}
                  <label class="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      bind:checked={selectedTemplateGroups[group.id]}
                    />
                    {group.name}
                  </label>
                {/each}
              </div>
            </fieldset>
          {/if}
          <Field label={t("level")}>
            <select class={inputClass} bind:value={templateLevel}>
              <option value="ordinary">{t("ordinary")}</option>
              <option value="admin">{t("adminLevel")}</option>
            </select>
          </Field>
          <details
            class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
          >
            <summary class="font-medium">{t("advancedPermissions")}</summary>
            <div class="mt-3 grid gap-3">
              {#each config.scopes.filter(hasTemplateRoles) as scope (scope.scope)}
                <fieldset
                  class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
                >
                  <legend class="px-1 text-sm font-medium">
                    {scope.label}
                  </legend>
                  <div class="flex flex-wrap gap-3">
                    {#each templateRoles(scope) as role (role.role)}
                      <label class="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          bind:checked={
                            grantSelections[`${scope.scope}\0${role.role}`]
                          }
                        />
                        {role.label}
                      </label>
                    {/each}
                  </div>
                </fieldset>
              {/each}
            </div>
          </details>
          <div>
            <Button variant="secondary" type="submit">
              {tab === "devices" ? t("pairDevice") : t("create")}
            </Button>
          </div>
        </form>

        {#if inviteLink && tab === "invites"}
          <ShareLink
            value={inviteLink}
            {t}
            onCopied={() => (notice = t("copied"))}
            onCopyFailed={() => (error = t("copyFailed"))}
          />
        {/if}
        {#if passLink && tab === "passes"}
          <ShareLink
            value={passLink}
            {t}
            onCopied={() => (notice = t("copied"))}
            onCopyFailed={() => (error = t("copyFailed"))}
          />
        {/if}
        {#if pairingLink && tab === "devices"}
          <ShareLink
            value={pairingLink}
            {t}
            onCopied={() => (notice = t("copied"))}
            onCopyFailed={() => (error = t("copyFailed"))}
          />
        {/if}

        {#if tab === "invites"}
          <input
            class={inputClass}
            type="search"
            placeholder={t("searchInvites")}
            bind:value={listQueries.invites}
            oninput={() => void run(() => loadInvites())}
          />
        {:else if tab === "passes"}
          <input
            class={inputClass}
            type="search"
            placeholder={t("searchPasses")}
            bind:value={listQueries.passes}
            oninput={() => void run(() => loadPasses())}
          />
        {:else}
          <input
            class={inputClass}
            type="search"
            placeholder={t("searchDevices")}
            bind:value={listQueries.devices}
            oninput={() => void run(() => loadDevices())}
          />
        {/if}

        {#if tab === "invites"}
          <ul class="grid gap-2">
            {#each invites as invite (invite.id)}<li
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
              >
                <span>
                  {invite.label} · {t("uses")}
                  {invite.uses}/{invite.maxUses ?? t("unlimited")}
                </span><Button
                  size="sm"
                  variant="danger"
                  onclick={() =>
                    askDelete(invite.label, () => deleteInvite(invite.id))}
                >
                  {t("delete")}
                </Button>
              </li>{/each}
          </ul>
        {:else if tab === "passes"}
          <ul class="grid gap-2">
            {#each passes as pass (pass.id)}<li
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
              >
                <span>
                  {pass.label} · {t("expires")}
                  {pass.expires ? formatAuthUiDate(pass.expires, locale) : ""}
                  {#if pass.disabled}<Badge>{t("disabled")}</Badge>{/if}
                </span>
                <span class="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onclick={() => void setPassDisabled(pass, !pass.disabled)}
                  >
                    {pass.disabled ? t("resume") : t("pause")}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onclick={() =>
                      askDelete(pass.label, () => deletePass(pass.id))}
                  >
                    {t("delete")}
                  </Button>
                </span>
              </li>{/each}
          </ul>
        {:else}
          <ul class="grid gap-2">
            {#each devices as row (row.device.id)}<li
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
              >
                <span>{row.device.label} · {row.device.code}</span>
                <span class="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onclick={() => void reconnectDevice(row)}
                  >
                    {t("reconnect")}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onclick={() =>
                      askDelete(row.device.label, () =>
                        deleteDevice(row.device.id),
                      )}
                  >
                    {t("revoke")}
                  </Button>
                </span>
              </li>{/each}
          </ul>
        {/if}
        {#if tab === "invites"}
          <div
            class="flex items-center justify-between gap-2 text-sm text-neutral-500"
          >
            <span>
              {t("showingCount", {
                shown: invites.length,
                total: totals.invites,
              })}
            </span>
            {#if invites.length < totals.invites}<Button
                size="sm"
                variant="secondary"
                onclick={() => void run(() => loadInvites(true))}
              >
                {t("loadMore")}
              </Button>{/if}
          </div>
        {:else if tab === "passes"}
          <div
            class="flex items-center justify-between gap-2 text-sm text-neutral-500"
          >
            <span>
              {t("showingCount", {
                shown: passes.length,
                total: totals.passes,
              })}
            </span>
            {#if passes.length < totals.passes}<Button
                size="sm"
                variant="secondary"
                onclick={() => void run(() => loadPasses(true))}
              >
                {t("loadMore")}
              </Button>{/if}
          </div>
        {:else}
          <div
            class="flex items-center justify-between gap-2 text-sm text-neutral-500"
          >
            <span>
              {t("showingCount", {
                shown: devices.length,
                total: totals.devices,
              })}
            </span>
            {#if devices.length < totals.devices}<Button
                size="sm"
                variant="secondary"
                onclick={() => void run(() => loadDevices(true))}
              >
                {t("loadMore")}
              </Button>{/if}
          </div>
        {/if}
      </div>
    {/if}

    {#if pendingDelete}
      <ConfirmDialog
        title={pendingDelete.title}
        message={pendingDelete.message}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        busy={deleteBusy}
        onConfirm={() => void confirmPendingDelete()}
        onCancel={() => (pendingDelete = undefined)}
      />
    {/if}
  </div>
</Card>
