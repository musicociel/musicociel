<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import {
    Copy,
    Download,
    EllipsisVertical,
    Headphones,
    Info,
    Maximize,
    Minimize,
    Pencil,
    Settings2,
    Trash2,
  } from "@lucide/svelte";
  import {
    AUTH_CHANGED_EVENT,
    deviceNameKey,
    leaveGuestPass,
    loadApiConfig,
    notifyAuthChanged,
    logoutAccount,
    renameDevice,
    type ApiConfig,
  } from "#lib/api";
  import * as m from "../paraglide/messages.js";
  import { getLocale, setLocale } from "../paraglide/runtime.js";
  import { fullscreen } from "../fullscreen.svelte.js";
  import {
    setThemePreference,
    themePreference,
    type ThemePreference,
  } from "../theme.js";
  import Alert from "@musicociel/ui/Alert.svelte";
  import AuthLink from "./AuthLink.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import { dismissDialogOnEscape } from "@musicociel/ui/dialog-escape.js";
  import Menu from "@musicociel/ui/Menu.svelte";
  import {
    menuDangerItemClass,
    menuItemClass,
  } from "@musicociel/ui/menu-classes.js";

  interface Props {
    fileActionLabel?: string;
    onFileAction?: () => void;
    editHref?: string;
    onDownload?: () => void;
    onCopyToLibrary?: () => void;
    onDisplaySettings?: () => void;
    displaySettingsOpen?: boolean;
    onRehearsal?: () => void;
    rehearsalOpen?: boolean;
  }

  let {
    fileActionLabel,
    onFileAction,
    editHref,
    onDownload,
    onCopyToLibrary,
    onDisplaySettings,
    displaySettingsOpen = false,
    onRehearsal,
    rehearsalOpen = false,
  }: Props = $props();
  let open = $state(false);
  let apiConfig = $state<ApiConfig | undefined>(undefined);
  let canManageAccess = $state(false);
  let deviceName = $state<string>(m.guestName());
  let nameDraft = $state("");
  let nameDialogOpen = $state(false);
  let nameSaving = $state(false);
  let nameError = $state("");
  let theme = $state<ThemePreference>("system");
  const hasDocumentActions = $derived(
    Boolean(
      editHref ||
      onRehearsal ||
      onDisplaySettings ||
      onCopyToLibrary ||
      onDownload,
    ),
  );

  function changeLocale(event: Event) {
    void setLocale(
      (event.currentTarget as HTMLSelectElement).value as "en" | "fr",
    );
  }

  function changeTheme(event: Event) {
    theme = (event.currentTarget as HTMLSelectElement).value as ThemePreference;
    setThemePreference(theme);
  }

  async function saveName() {
    nameSaving = true;
    nameError = "";
    try {
      const device = await renameDevice(
        nameDraft.trim() || m.guestName(),
        "device",
      );
      deviceName = device.name;
      nameDialogOpen = false;
    } catch {
      nameError = m.error();
    } finally {
      nameSaving = false;
    }
  }

  async function reloadConfig() {
    const localDeviceName =
      localStorage.getItem(deviceNameKey) || m.guestName();
    try {
      const config = await loadApiConfig();
      apiConfig = config;
      canManageAccess = config.canManageAccess;
      deviceName = config.device?.label || localDeviceName;
    } catch {
      apiConfig = undefined;
      canManageAccess = false;
      deviceName = localDeviceName;
    }
  }

  async function handleSignOut() {
    open = false;
    await logoutAccount();
    notifyAuthChanged();
    window.location.reload();
  }

  async function handleLeavePass() {
    open = false;
    await leaveGuestPass();
    window.location.reload();
  }

  async function handleRemoveDevice() {
    open = false;
    const response = await fetch("/api/auth/device", { method: "DELETE" });
    if (response.ok) window.location.reload();
  }

  onMount(() => {
    const handleAuthChanged = () => {
      void reloadConfig();
    };
    window.addEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
    void reloadConfig();
    theme = themePreference();
    const unwatchFullscreen = fullscreen.watch();

    return () => {
      window.removeEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
      unwatchFullscreen();
    };
  });
</script>

<!-- Canonical /auth pages are server routes outside the SvelteKit router. -->
<!-- eslint-disable svelte/no-navigation-without-resolve -->

<Menu
  bind:open
  label={m.more()}
  panelId="header-more-menu"
  panelClass="right-0 w-64 max-h-[calc(100dvh-3.5rem)] overflow-y-auto gap-1 p-2"
  class="inline-flex h-9 w-9 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 sm:h-10 sm:w-10 dark:text-neutral-300 dark:hover:bg-neutral-800"
>
  {#snippet trigger()}
    <EllipsisVertical size={20} strokeWidth={1.9} aria-hidden="true" />
  {/snippet}

  {#if hasDocumentActions}
    <div
      class={[
        "flex flex-col gap-0.5 border-b border-neutral-200 pb-1 last:border-b-0 dark:border-neutral-700",
        !editHref &&
          !onCopyToLibrary &&
          !onDownload &&
          "more-menu-display-settings",
      ]}
      role="group"
      aria-label={m.menuSongOrList()}
    >
      <p
        class="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400"
      >
        {m.menuSongOrList()}
      </p>
      {#if editHref}
        <a class={menuItemClass} href={editHref}>
          <Pencil size={16} aria-hidden="true" />
          {m.editSong()}
        </a>
      {/if}
      {#if onRehearsal}
        <button
          type="button"
          class={`more-menu-display-settings ${menuItemClass}`}
          aria-pressed={rehearsalOpen}
          onclick={() => onRehearsal?.()}
        >
          <Headphones size={16} aria-hidden="true" />
          {m.rehearsal()}
        </button>
      {/if}
      {#if onDisplaySettings}
        <button
          type="button"
          class={`more-menu-display-settings ${menuItemClass}`}
          onclick={() => onDisplaySettings?.()}
        >
          <Settings2 size={16} aria-hidden="true" />
          {displaySettingsOpen ? m.hideDisplaySettings() : m.displaySettings()}
        </button>
      {/if}
      {#if onCopyToLibrary}
        <button
          type="button"
          class={menuItemClass}
          onclick={() => onCopyToLibrary?.()}
        >
          <Copy size={16} aria-hidden="true" />
          {m.copyToLibrary()}
        </button>
      {/if}
      {#if onDownload}
        <button
          type="button"
          class={menuItemClass}
          onclick={() => onDownload?.()}
        >
          <Download size={16} aria-hidden="true" />
          {m.download()}
        </button>
      {/if}
    </div>
  {/if}

  <div
    class="grid gap-0.5 border-b border-neutral-200 pb-1 last:border-b-0 dark:border-neutral-700"
    role="group"
    aria-label={m.menuView()}
  >
    <p
      class="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400"
    >
      {m.menuView()}
    </p>
    {#if fullscreen.supported}
      <button
        type="button"
        class={menuItemClass}
        onclick={() => void fullscreen.toggle()}
      >
        {#if fullscreen.active}
          <Minimize size={16} aria-hidden="true" />
          {m.exitFullscreen()}
        {:else}
          <Maximize size={16} aria-hidden="true" />
          {m.fullscreen()}
        {/if}
      </button>
    {/if}
    <label
      class="grid gap-1 px-3 py-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
    >
      <span>{m.theme()}</span>
      <select
        aria-label={m.theme()}
        value={theme}
        onchange={changeTheme}
        class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
      >
        <option value="system">{m.themeSystem()}</option>
        <option value="light">{m.themeLight()}</option>
        <option value="dark">{m.themeDark()}</option>
      </select>
    </label>
    <label
      class="grid gap-1 px-3 py-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
    >
      <span>{m.language()}</span>
      <select
        aria-label={m.selectLanguage()}
        value={getLocale()}
        onchange={changeLocale}
        class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
      >
        <option value="en">{m.languageEnglish()}</option>
        <option value="fr">{m.languageFrench()}</option>
      </select>
    </label>
  </div>

  {#if apiConfig?.features.account}
    <div
      class="grid gap-0.5 border-b border-neutral-200 pb-1 last:border-b-0 dark:border-neutral-700"
      role="group"
      aria-label={m.menuAccount()}
    >
      <p
        class="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400"
      >
        {m.menuAccount()}
      </p>
      {#if !apiConfig.user}
        <button
          type="button"
          class={`justify-between ${menuItemClass}`}
          onclick={() => {
            nameDraft = deviceName;
            nameError = "";
            nameDialogOpen = true;
          }}
        >
          <span>{m.deviceName()}</span>
          <span class="max-w-28 truncate text-xs text-neutral-500">
            {deviceName}
          </span>
        </button>
      {/if}
      {#if apiConfig.user}
        <AuthLink
          href="/auth/account"
          class={`justify-between ${menuItemClass}`}
        >
          <span>{m.account()}</span>
          <span class="max-w-28 truncate text-xs text-neutral-500">
            {apiConfig.user.name}
          </span>
        </AuthLink>
        <button type="button" class={menuItemClass} onclick={handleSignOut}>
          {m.signOut()}
        </button>
      {:else}
        <AuthLink
          href={`/auth/login?returnTo=${encodeURIComponent(page.url.pathname + page.url.search + page.url.hash)}`}
          class={menuItemClass}
        >
          {m.signIn()}
        </AuthLink>
      {/if}
      {#if apiConfig.device}
        <div
          class="rounded-lg bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
        >
          {m.pairedDeviceLabel()} <strong>{apiConfig.device.label}</strong> (
          {apiConfig.device.code})
        </div>
        <button
          type="button"
          class={menuDangerItemClass}
          onclick={handleRemoveDevice}
        >
          {m.removeThisDevice()}
        </button>
      {/if}
      {#if apiConfig.pass}
        <button type="button" class={menuItemClass} onclick={handleLeavePass}>
          {m.leaveGuestPass()}
        </button>
      {/if}
    </div>
  {/if}
  {#if apiConfig?.features.account && canManageAccess}
    <div
      class="grid gap-0.5 border-b border-neutral-200 pb-1 last:border-b-0 dark:border-neutral-700"
      role="group"
      aria-label={m.menuAdmin()}
    >
      <p
        class="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase dark:text-neutral-400"
      >
        {m.menuAdmin()}
      </p>
      <AuthLink href="/auth/access" class={menuItemClass}>
        {m.access()}
      </AuthLink>
      {#if apiConfig.superuser}
        <a href="/#/display-groups" class={menuItemClass}>
          {m.displayGroupsTitle()}
        </a>
      {/if}
    </div>
  {/if}
  <a href={resolve("/about")} class={menuItemClass}>
    <Info size={16} aria-hidden="true" />
    {m.aboutMusicociel()}
  </a>
  {#if fileActionLabel && onFileAction}
    <button
      type="button"
      class={menuDangerItemClass}
      onclick={() => onFileAction?.()}
    >
      <Trash2 size={16} aria-hidden="true" />
      {fileActionLabel}
    </button>
  {/if}
</Menu>

{#if nameDialogOpen}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
  >
    <div
      class="grid w-full max-w-md gap-4 rounded-t-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl"
      role="dialog"
      aria-modal="true"
      aria-label={m.deviceName()}
      {@attach dismissDialogOnEscape(() => (nameDialogOpen = false))}
    >
      <h2 class="text-base font-semibold">{m.deviceName()}</h2>
      <label class="grid gap-1 text-sm">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.deviceName()}
        </span>
        <input
          bind:value={nameDraft}
          maxlength="60"
          autocomplete="nickname"
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>
      {#if nameError}
        <Alert>{nameError}</Alert>
      {/if}
      <div class="flex justify-end gap-2">
        <Button
          variant="secondary"
          disabled={nameSaving}
          onclick={() => (nameDialogOpen = false)}
        >
          {m.cancel()}
        </Button>
        <Button disabled={nameSaving} onclick={() => void saveName()}>
          {m.saveName()}
        </Button>
      </div>
    </div>
  </div>
{/if}
