<script lang="ts">
  import { tick } from "svelte";
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import {
    authClient,
    elevateThenNavigate,
    formatAuthUiDate,
    type UiConfig,
  } from "./api";
  import DeviceCard from "./DeviceCard.svelte";
  import ExpirationInput from "./ExpirationInput.svelte";
  import PasswordFields from "./PasswordFields.svelte";
  import ScopeRolesEditor from "./ScopeRolesEditor.svelte";
  import PatScopes from "./PatScopes.svelte";
  import PassList from "./PassList.svelte";
  import type { PatInfo } from "@musicociel/auth/client";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    config: UiConfig;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
    locale: string;
    onChanged: () => Promise<void> | void;
  }

  let { config, t, locale, onChanged }: Props = $props();

  const initialName = () => config.user?.name ?? "";
  const initialEmail = () => config.user?.email ?? "";
  const initialUsername = () => config.user?.localUsername ?? "";
  let name = $state(initialName());
  let email = $state(initialEmail());
  let username = $state(initialUsername());
  let password = $state("");
  let confirmPassword = $state("");
  let passwordValid = $state(false);
  let tokens = $state<PatInfo[]>([]);
  let tokenLabel = $state("");
  let tokenLabelInput = $state<HTMLInputElement | undefined>();
  let tokenExpiry = $state<string | null>(
    new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(),
  );
  let unrestricted = $state(true);
  let selectedScopeRoles = $state<Record<string, string[]>>({});
  let showTokenForm = $state(false);
  let createdToken = $state("");
  let busy = $state(false);
  let error = $state("");
  let notice = $state("");

  const user = $derived(config.user);
  const showPats = $derived((config.patScopes?.length ?? 0) > 0);

  function errorText(cause: unknown): string {
    const code = cause instanceof Error ? cause.message : "";
    if (code === "forbidden" || code === "pat_forbidden") return t("forbidden");
    if (code === "local_password_not_allowed")
      return t("localPasswordNotAllowed");
    return code ? `${t("requestFailed")} (${code})` : t("requestFailed");
  }

  async function refreshTokens() {
    if (!user) return;
    try {
      tokens = await authClient.listTokens();
    } catch {
      tokens = [];
    }
  }

  async function saveProfile(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await authClient.updateProfile({ name: name.trim() });
      let verificationSent = false;
      if (email.trim() !== (user?.email ?? "")) {
        verificationSent = (await authClient.updateEmail(email.trim()))
          .verificationSent;
      }
      notice = verificationSent ? t("verificationSent") : t("profileSaved");
      await onChanged();
    } catch (cause) {
      error = errorText(cause);
    } finally {
      busy = false;
    }
  }

  async function resendVerification() {
    if (!user?.email) return;
    busy = true;
    error = "";
    try {
      await authClient.updateEmail(user.email);
      notice = t("verificationSent");
    } catch (cause) {
      error = errorText(cause);
    } finally {
      busy = false;
    }
  }

  async function saveUsername(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await authClient.setLocalCredentials({ username: username.trim() });
      notice = t("profileSaved");
      await onChanged();
    } catch (cause) {
      error = errorText(cause);
    } finally {
      busy = false;
    }
  }

  async function saveLocal(event: Event) {
    event.preventDefault();
    if (!passwordValid) return;
    busy = true;
    error = "";
    try {
      await authClient.setLocalCredentials({ password });
      password = "";
      confirmPassword = "";
      notice = t("accessGranted");
      await onChanged();
    } catch (cause) {
      error = errorText(cause);
    } finally {
      busy = false;
    }
  }

  function selectedScopes() {
    if (unrestricted) return [];
    const scopes: Array<{ scope: string; rights: string[] }> = [];
    for (const scope of config.patScopes) {
      const rights = selectedScopeRoles[scope.scope] ?? [];
      if (rights.length) scopes.push({ scope: scope.scope, rights });
    }
    return scopes;
  }

  async function createToken(event: Event) {
    event.preventDefault();
    busy = true;
    error = "";
    notice = "";
    createdToken = "";
    try {
      const expiresInDays = tokenExpiry
        ? Math.max(
            1,
            Math.ceil((Date.parse(tokenExpiry) - Date.now()) / 86_400_000),
          )
        : undefined;
      const created = await authClient.createToken({
        label: tokenLabel.trim(),
        ...(expiresInDays !== undefined ? { expiresInDays } : {}),
        ...(unrestricted ? {} : { scopes: selectedScopes() }),
      });
      createdToken = created.token;
      tokenLabel = "";
      await refreshTokens();
    } catch (cause) {
      error = errorText(cause);
    } finally {
      busy = false;
    }
  }

  async function deleteToken(id: string) {
    error = "";
    notice = "";
    try {
      await authClient.deleteToken(id);
      await refreshTokens();
    } catch (cause) {
      error = errorText(cause);
    }
  }

  function duplicateToken(token: PatInfo) {
    const entries = token.scopes ?? [];
    const exactPermissionsAvailable = entries.every((entry) =>
      entry.rights.every((right) =>
        config.patScopes.some(
          (scope) =>
            scope.scope === entry.scope &&
            scope.roles.some((role) => role.role === right),
        ),
      ),
    );
    if (!exactPermissionsAvailable) {
      error = t("tokenPermissionsUnavailable");
      return;
    }
    error = "";
    tokenLabel = token.label;
    tokenExpiry = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
    unrestricted = entries.length === 0;
    selectedScopeRoles = {};
    for (const entry of entries) {
      selectedScopeRoles[entry.scope] = [...entry.rights];
    }
    showTokenForm = true;
    createdToken = "";
    notice = t("tokenFormPrefilled");
    void tick().then(() => tokenLabelInput?.focus());
  }

  function toggleTokenForm() {
    showTokenForm = !showTokenForm;
    if (showTokenForm) void tick().then(() => tokenLabelInput?.focus());
  }

  function patEditorScope(scope: UiConfig["patScopes"][number]) {
    return {
      scope: scope.scope,
      label: scope.label,
      roles: scope.roles,
      orderedRoles: [],
      flatRoles: scope.roles.map((role) => role.role),
      canManage: true,
    };
  }

  function linkUrl(provider: string): string {
    const url = new URL("/auth/oidc/link", window.location.origin);
    url.searchParams.set("provider", provider);
    url.searchParams.set("returnTo", "/auth/account");
    return `${url.pathname}${url.search}`;
  }

  async function unlink(provider: string, subject: string) {
    error = "";
    try {
      await authClient.unlinkIdentity(provider, subject);
      await onChanged();
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function forgetPass() {
    error = "";
    try {
      await authClient.forgetPass();
      notice = t("temporaryAccessForgotten");
      await onChanged();
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function logout() {
    await authClient.logout().catch(() => undefined);
    window.location.assign("/auth/login");
  }

  $effect(() => {
    if (user) void refreshTokens();
  });
</script>

{#if !user}
  <div class="grid gap-5">
    <Card>
      <div class="grid gap-3">
        <p>{t("notSignedIn")}</p>
        <Button
          variant="primary"
          onclick={() =>
            window.location.assign("/auth/login?returnTo=%2Fauth%2Faccount")}
        >
          {t("signIn")}
        </Button>
      </div>
    </Card>
    {#if config.passes.length > 0}
      <PassList passes={config.passes} {locale} {t} onForget={forgetPass} />
    {/if}
    {#if config.device}
      <DeviceCard device={config.device} {t} {onChanged} />
    {/if}
  </div>
{:else}
  <div class="grid gap-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 class="text-2xl font-semibold">{t("accountTitle")}</h1>
        <p class="text-sm text-neutral-600 dark:text-neutral-300">
          {t("signedInAs", { name: user.name })}
        </p>
      </div>
      <Button variant="secondary" onclick={logout}>{t("signOut")}</Button>
    </div>

    {#if error}<Alert variant="error">{error}</Alert>{/if}
    {#if notice}<Alert variant="success">{notice}</Alert>{/if}

    {#if config.device}
      <DeviceCard device={config.device} {t} {onChanged} />
    {/if}

    {#if config.passes.length > 0}
      <PassList passes={config.passes} {locale} {t} onForget={forgetPass} />
    {/if}

    <Card>
      <form class="grid gap-4" onsubmit={saveProfile}>
        <h2 class="text-lg font-semibold">{t("profile")}</h2>
        <Field label={t("displayName")}>
          <input class={inputClass} bind:value={name} required />
        </Field>
        <Field label={t("email")}>
          <input class={inputClass} type="email" bind:value={email} />
        </Field>
        <div class="flex items-center gap-2">
          <Button variant="primary" type="submit" disabled={busy}>
            {t("save")}
          </Button>
          {#if user.emailVerified}
            <Badge>{t("active")}</Badge>
          {:else if user.email}
            <Button
              size="sm"
              variant="secondary"
              type="button"
              disabled={busy}
              onclick={() => void resendVerification()}
            >
              {t("resendVerification")}
            </Button>
          {/if}
        </div>
      </form>
    </Card>

    <Card>
      <div class="grid gap-4">
        <h2 class="text-lg font-semibold">{t("authenticationMethods")}</h2>
        {#if config.canUseLocalPassword !== false}
          <form
            class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            onsubmit={saveUsername}
          >
            <h3 class="font-medium">{t("username")}</h3>
            <div class="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <Field label={t("username")}>
                <input
                  class={inputClass}
                  bind:value={username}
                  autocomplete="username"
                  required
                />
              </Field>
              <Button variant="secondary" type="submit" disabled={busy}>
                {t("saveUsername")}
              </Button>
            </div>
          </form>
          <form
            class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            onsubmit={saveLocal}
          >
            <h3 class="font-medium">
              {user.localUsername
                ? t("changeLocalPassword")
                : t("setLocalPassword")}
            </h3>
            {#if !user.localUsername}
              <p class="text-sm text-neutral-500 dark:text-neutral-400">
                {t("usernameRequiredForPassword")}
              </p>
            {/if}
            <PasswordFields
              bind:password
              bind:confirm={confirmPassword}
              bind:valid={passwordValid}
              policy={config.passwordPolicy}
              {t}
            />
            <div>
              <Button
                variant="secondary"
                type="submit"
                disabled={busy || !passwordValid || !user.localUsername}
              >
                {t("savePassword")}
              </Button>
            </div>
          </form>
        {/if}
        {#if config.providers.length > 0}
          <section class="grid gap-2">
            <h3 class="font-medium">{t("linkedIdentities")}</h3>
            {#if user.identities.length === 0}
              <p class="text-sm text-neutral-500 dark:text-neutral-400">
                {t("noLinkedIdentities")}
              </p>
            {:else}
              <ul class="grid gap-2">
                {#each user.identities as identity (`${identity.provider}:${identity.subject}`)}
                  <li
                    class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
                  >
                    <span class="min-w-0 truncate text-sm">
                      <strong>{identity.provider}</strong> · {identity.username ??
                        identity.email ??
                        identity.subject}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onclick={() =>
                        void unlink(identity.provider, identity.subject)}
                    >
                      {t("unlink")}
                    </Button>
                  </li>
                {/each}
              </ul>
            {/if}
            <div class="flex flex-wrap gap-2">
              {#each config.providers.filter((provider) => provider.signInAllowed !== false) as provider (provider.id)}
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() =>
                    void elevateThenNavigate(linkUrl(provider.id), config.user)}
                >
                  {t("link")}
                  {provider.name}
                </Button>
              {/each}
            </div>
          </section>
        {/if}
      </div>
    </Card>

    {#if showPats}
      <Card>
        <div class="grid gap-4">
          <h2 class="text-lg font-semibold">{t("personalAccessTokens")}</h2>
          {#if createdToken}
            <Alert variant="success">
              <div class="grid gap-2">
                <strong>{t("tokenCreated")}</strong>
                <span>{t("copyTokenWarning")}</span>
                <input
                  class={inputClass}
                  readonly
                  value={createdToken}
                  onclick={(event) => event.currentTarget.select()}
                />
              </div>
            </Alert>
          {/if}
          <div>
            <Button ariaPressed={showTokenForm} onclick={toggleTokenForm}>
              {t("createToken")}
            </Button>
          </div>
          {#if showTokenForm}
            <form
              class="grid gap-4 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
              onsubmit={createToken}
            >
              <Field label={t("tokenLabel")}>
                <input
                  class={inputClass}
                  bind:this={tokenLabelInput}
                  bind:value={tokenLabel}
                  required
                />
              </Field>
              <ExpirationInput
                bind:value={tokenExpiry}
                allowNever
                {locale}
                {t}
              />
              <label class="flex items-center gap-2 text-sm">
                <input type="checkbox" bind:checked={unrestricted} />
                {t("allPatEligibleRights")}
              </label>
              {#if !unrestricted}
                <div class="grid gap-3">
                  {#each config.patScopes as scope (scope.scope)}
                    <fieldset
                      class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
                    >
                      <legend class="px-1 text-sm font-medium">
                        {scope.label}
                      </legend>
                      <ScopeRolesEditor
                        scope={patEditorScope(scope)}
                        roles={selectedScopeRoles[scope.scope] ?? []}
                        mode="pat"
                        idPrefix={`pat-${scope.scope}`}
                        onRolesChange={(next) => {
                          selectedScopeRoles = {
                            ...selectedScopeRoles,
                            [scope.scope]: next,
                          };
                        }}
                        {t}
                      />
                    </fieldset>
                  {/each}
                </div>
              {/if}
              <div>
                <Button variant="primary" type="submit" disabled={busy}>
                  {t("create")}
                </Button>
              </div>
            </form>
          {/if}
          {#if tokens.length === 0}
            <p class="text-sm text-neutral-500 dark:text-neutral-400">
              {t("noTokens")}
            </p>
          {:else}
            <ul class="grid gap-2">
              {#each tokens as token (token.id)}
                <li
                  class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
                >
                  <div class="grid min-w-0 gap-1">
                    <p class="truncate font-medium">{token.label}</p>
                    <p class="text-xs text-neutral-500 dark:text-neutral-400">
                      {token.prefix}… · {t("created")}
                      {formatAuthUiDate(token.created, locale)}{token.expiresAt
                        ? ` · ${t("expires")} ${formatAuthUiDate(token.expiresAt, locale)}`
                        : ""}
                    </p>
                    <PatScopes scopes={token.scopes} {config} {t} />
                  </div>
                  <div class="flex shrink-0 flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onclick={() => duplicateToken(token)}
                    >
                      {t("createSimilar")}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onclick={() => void deleteToken(token.id)}
                    >
                      {t("revoke")}
                    </Button>
                  </div>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      </Card>
    {/if}
  </div>
{/if}
