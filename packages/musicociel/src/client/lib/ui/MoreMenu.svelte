<script lang="ts">
  import { onMount } from "svelte";
  import {
    EllipsisVertical,
    Headphones,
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
  import Button from "./Button.svelte";
  import { dismissDialogOnEscape } from "./dialog-escape.js";
  import IconButton from "./IconButton.svelte";

  interface Props {
    fileActionLabel?: string;
    onFileAction?: () => void;
    onDisplaySettings?: () => void;
    displaySettingsOpen?: boolean;
    onRehearsal?: () => void;
    rehearsalOpen?: boolean;
  }

  let {
    fileActionLabel,
    onFileAction,
    onDisplaySettings,
    displaySettingsOpen = false,
    onRehearsal,
    rehearsalOpen = false,
  }: Props = $props();
  let open = $state(false);
  let apiConfig = $state<ApiConfig | undefined>(undefined);
  let staticMode = $state(false);
  let canManageAccess = $state(false);
  let deviceName = $state("Guest");
  let nameDraft = $state("");
  let nameDialogOpen = $state(false);
  let nameSaving = $state(false);
  let nameError = $state("");
  let theme = $state<"system" | "light" | "dark">("system");

  function applyTheme(preference = theme) {
    const dark =
      preference === "dark" ||
      (preference === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  }

  function changeLocale(event: Event) {
    void setLocale(
      (event.currentTarget as HTMLSelectElement).value as "en" | "fr",
    );
  }

  function changeTheme(event: Event) {
    theme = (event.currentTarget as HTMLSelectElement).value as typeof theme;
    localStorage.setItem("musicociel.theme", theme);
    applyTheme();
  }

  async function saveName() {
    nameSaving = true;
    nameError = "";
    try {
      const device = await renameDevice(nameDraft.trim() || "Guest");
      deviceName = device.name;
      nameDialogOpen = false;
    } catch {
      nameError = m.error();
    } finally {
      nameSaving = false;
    }
  }

  async function reloadConfig() {
    const localDeviceName = localStorage.getItem(deviceNameKey) || "Guest";
    try {
      const config = await loadApiConfig();
      apiConfig = config;
      staticMode = Boolean(config.staticMode);
      canManageAccess = config.canManageAccess;
      deviceName = config.user?.name || localDeviceName;
    } catch {
      apiConfig = undefined;
      staticMode = false;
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
    const response = await fetch("/api/auth/client", { method: "DELETE" });
    if (response.ok) window.location.reload();
  }

  onMount(() => {
    const handleAuthChanged = () => {
      void reloadConfig();
    };
    window.addEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
    void reloadConfig();
    const savedTheme = localStorage.getItem("musicociel.theme");
    if (
      savedTheme === "system" ||
      savedTheme === "light" ||
      savedTheme === "dark"
    )
      theme = savedTheme;
    applyTheme();

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const updateSystemTheme = () => {
      if (theme === "system") applyTheme();
    };
    media.addEventListener("change", updateSystemTheme);

    return () => {
      window.removeEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
      media.removeEventListener("change", updateSystemTheme);
    };
  });
</script>

<div class="relative">
  <IconButton
    icon={EllipsisVertical}
    label={m.more()}
    class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
    expanded={open}
    controls="header-more-menu"
    onclick={() => (open = !open)}
  />
  {#if open}
    <button
      type="button"
      class="fixed inset-0 z-20"
      aria-label={m.close()}
      onclick={() => (open = false)}
    ></button>
    <div
      id="header-more-menu"
      class="absolute right-0 top-full z-30 grid w-64 gap-3 rounded-xl border border-neutral-200 bg-white p-3 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
    >
      {#if fileActionLabel && onFileAction}
        <button
          type="button"
          onclick={() => {
            open = false;
            onFileAction?.();
          }}
          class="flex min-h-10 items-center gap-2 rounded-lg px-3 text-left text-sm font-semibold text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950"
        >
          <Trash2 size={16} aria-hidden="true" />
          {fileActionLabel}
        </button>
      {/if}
      {#if onRehearsal}
        <button
          type="button"
          onclick={() => {
            open = false;
            onRehearsal?.();
          }}
          class="more-menu-display-settings min-h-10 items-center gap-2 rounded-lg px-3 text-left text-sm font-semibold text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
          aria-pressed={rehearsalOpen}
        >
          <Headphones size={16} aria-hidden="true" />
          {m.rehearsal()}
        </button>
      {/if}
      {#if onDisplaySettings}
        <button
          type="button"
          onclick={() => {
            open = false;
            onDisplaySettings?.();
          }}
          class="more-menu-display-settings min-h-10 items-center gap-2 rounded-lg px-3 text-left text-sm font-semibold text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
        >
          <Settings2 size={16} aria-hidden="true" />
          {displaySettingsOpen ? m.hideDisplaySettings() : m.settings()}
        </button>
      {/if}
      {#if !staticMode}
        <button
          type="button"
          onclick={() => {
            nameDraft = deviceName;
            nameError = "";
            nameDialogOpen = true;
            open = false;
          }}
          class="flex min-h-10 items-center justify-between gap-2 rounded-lg px-3 text-left text-sm font-semibold text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
        >
          <span>{m.yourName()}</span>
          <span class="max-w-28 truncate text-xs font-normal text-neutral-500">
            {deviceName}
          </span>
        </button>
        {#if apiConfig?.user}
          <a
            href="/login?manage=1"
            onclick={() => (open = false)}
            class="flex min-h-10 items-center justify-between gap-2 rounded-lg px-3 text-sm font-semibold text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
          >
            <span>Account</span>
            <span
              class="max-w-28 truncate text-xs font-normal text-neutral-500"
            >
              {apiConfig.user.name}
            </span>
          </a>
          <button
            type="button"
            onclick={handleSignOut}
            class="flex min-h-10 items-center rounded-lg px-3 text-left text-sm font-semibold text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800"
          >
            Sign out
          </button>
        {:else}
          <a
            href="/login"
            onclick={() => (open = false)}
            class="flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
          >
            Sign in
          </a>
        {/if}
        {#if apiConfig?.client}
          <div
            class="rounded-lg bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
          >
            Paired: <strong>{apiConfig.client.label}</strong> ({apiConfig.client
              .code})
          </div>
          <button
            type="button"
            onclick={handleRemoveDevice}
            class="flex min-h-10 items-center rounded-lg px-3 text-left text-sm font-semibold text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950"
          >
            Remove this device
          </button>
        {/if}
        {#if apiConfig?.pass}
          <button
            type="button"
            onclick={handleLeavePass}
            class="flex min-h-10 items-center rounded-lg px-3 text-left text-sm font-semibold text-amber-800 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950"
          >
            Leave guest pass
          </button>
        {/if}
      {/if}
      {#if !staticMode && canManageAccess}
        <a
          href="/devices"
          onclick={() => (open = false)}
          class="flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold text-brand-800 hover:bg-brand-50 dark:text-brand-200 dark:hover:bg-neutral-800"
        >
          {m.access()}
        </a>
      {/if}
      <label
        class="grid gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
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
      <label
        class="grid gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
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
    </div>
  {/if}
</div>

{#if nameDialogOpen}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
  >
    <div
      class="grid w-full max-w-md gap-4 rounded-t-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl"
      role="dialog"
      aria-modal="true"
      aria-label={m.yourName()}
      {@attach dismissDialogOnEscape(() => (nameDialogOpen = false))}
    >
      <h2 class="text-base font-semibold">{m.yourName()}</h2>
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
        <p class="text-sm text-red-700 dark:text-red-300" role="alert">
          {nameError}
        </p>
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
