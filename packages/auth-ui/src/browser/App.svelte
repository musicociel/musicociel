<script lang="ts">
  import { House } from "@lucide/svelte";
  import Alert from "@musicociel/ui/Alert.svelte";
  import Login from "./Login.svelte";
  import Join from "./Join.svelte";
  import Account from "./Account.svelte";
  import Access from "./Access.svelte";
  import AccessLocksPage from "./AccessLocksPage.svelte";
  import UsersPage from "./UsersPage.svelte";
  import GroupsPage from "./GroupsPage.svelte";
  import DevicesPage from "./DevicesPage.svelte";
  import InvitesPage from "./InvitesPage.svelte";
  import TemporaryAccessPage from "./TemporaryAccessPage.svelte";
  import TokensPage from "./TokensPage.svelte";
  import ElevationDialog from "./ElevationDialog.svelte";
  import {
    bootstrap,
    loadUiConfig,
    preferredLocale,
    replayElevatedRequest,
    type UiConfig,
  } from "./api";
  import { mergeMessages, translate, type AuthUiMessages } from "./messages";

  const boot = bootstrap();
  const locale = preferredLocale(boot);
  const messages: AuthUiMessages = mergeMessages(locale, boot.messages);
  let config = $state<UiConfig | undefined>();
  let error = $state("");

  const detailId = $derived.by(() => {
    const parts = (boot.path ?? "").split("/").filter(Boolean);
    return parts.length >= 3 ? decodeURIComponent(parts[2] ?? "") : undefined;
  });

  function t(
    key: keyof AuthUiMessages,
    params: Record<string, string | number> = {},
  ) {
    return translate(messages[key], params);
  }

  async function refresh() {
    error = "";
    try {
      config = await loadUiConfig(locale);
    } catch {
      error = t("requestFailed");
    }
  }

  void (async () => {
    await refresh();
    if (await replayElevatedRequest()) await refresh();
  })();

  type ThemePreference = "system" | "light" | "dark";

  function storedTheme(): ThemePreference {
    const key = boot.branding.themeStorageKey;
    const value = key ? localStorage.getItem(key) : null;
    return value === "light" || value === "dark" ? value : "system";
  }

  let theme = $state<ThemePreference>(storedTheme());

  function applyTheme(preference = theme) {
    const dark =
      preference === "dark" ||
      (preference === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  }

  function chooseTheme(event: Event) {
    theme = (event.currentTarget as HTMLSelectElement).value as ThemePreference;
    if (boot.branding.themeStorageKey) {
      localStorage.setItem(boot.branding.themeStorageKey, theme);
    }
    applyTheme();
  }

  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", () => {
      if (theme === "system") applyTheme();
    });

  function localeName(value: string): string {
    if (value === "en") return "English";
    if (value === "fr") return "Français";
    return value;
  }

  function chooseLocale(event: Event) {
    const value = event.currentTarget as HTMLSelectElement;
    if (boot.branding.localeStorageKey) {
      localStorage.setItem(boot.branding.localeStorageKey, value.value);
    }
    window.location.reload();
  }

  type ManagementPage =
    | "account"
    | "access"
    | "access-locks"
    | "users"
    | "groups"
    | "devices"
    | "invites"
    | "temporary-access"
    | "tokens";

  function navItems(current: UiConfig): Array<{
    page: ManagementPage;
    href: string;
    label: string;
  }> {
    const items: Array<{ page: ManagementPage; href: string; label: string }> =
      [{ page: "account", href: "/auth/account", label: t("accountTitle") }];
    if (current.canManageAnyScope || current.isAdmin) {
      items.push({
        page: "access",
        href: "/auth/access",
        label: t("accessTitle"),
      });
    }
    if (current.isAdmin) {
      items.push(
        {
          page: "access-locks",
          href: "/auth/access-locks",
          label: t("locks"),
        },
        { page: "users", href: "/auth/users", label: t("users") },
        { page: "tokens", href: "/auth/tokens", label: t("tokens") },
        { page: "groups", href: "/auth/groups", label: t("groups") },
        { page: "devices", href: "/auth/devices", label: t("devices") },
        { page: "invites", href: "/auth/invites", label: t("invites") },
        {
          page: "temporary-access",
          href: "/auth/temporary-access",
          label: t("temporaryAccess"),
        },
      );
    }
    return items;
  }

  function linkClass(active: boolean, mobile = false): string {
    return `rounded-full px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
      active
        ? "bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
        : "text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
    } ${mobile ? "" : "block rounded-lg"}`;
  }

  const managementPages = new Set<ManagementPage>([
    "account",
    "access",
    "access-locks",
    "users",
    "groups",
    "devices",
    "invites",
    "temporary-access",
    "tokens",
  ]);
  const currentManagementPage = $derived(
    managementPages.has(boot.page as ManagementPage)
      ? (boot.page as ManagementPage)
      : undefined,
  );
  const showManagementNav = $derived(
    config?.user !== undefined && navItems(config).length > 0,
  );
</script>

<div class="min-h-dvh bg-neutral-50 dark:bg-neutral-950">
  <header
    class="sticky top-0 z-30 border-b border-neutral-200 bg-white/90 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/90"
  >
    <div
      class="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2"
    >
      <a
        href="/auth/account"
        class="flex shrink-0 items-center gap-2 font-semibold"
      >
        {#if boot.branding.logoUrl}
          <img src={boot.branding.logoUrl} alt="" class="h-7 w-7 rounded" />
        {/if}
        <span class="truncate">{boot.branding.name}</span>
      </a>
      <nav
        class="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-sm"
        aria-label={t("accountTitle")}
      >
        {#if boot.branding.themeStorageKey}
          <label class="sr-only" for="auth-ui-theme">{t("theme")}</label>
          <select
            id="auth-ui-theme"
            class="min-h-8 rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            aria-label={t("theme")}
            onchange={chooseTheme}
          >
            <option value="system" selected={theme === "system"}>
              {t("themeSystem")}
            </option>
            <option value="light" selected={theme === "light"}>
              {t("themeLight")}
            </option>
            <option value="dark" selected={theme === "dark"}>
              {t("themeDark")}
            </option>
          </select>
        {/if}
        {#if (boot.locales ?? []).length > 1}
          <label class="sr-only" for="auth-ui-language">{t("language")}</label>
          <select
            id="auth-ui-language"
            class="min-h-8 rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            aria-label={t("language")}
            onchange={chooseLocale}
          >
            {#each boot.locales ?? [] as option (option)}
              <option value={option} selected={option === locale}>
                {localeName(option)}
              </option>
            {/each}
          </select>
        {/if}
        <a
          class="inline-flex items-center gap-1 rounded-md px-2 py-1 whitespace-nowrap text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          href={boot.branding.homeUrl ?? "/"}
          aria-label={t("backToApp")}
        >
          <House size={16} aria-hidden="true" />
          <span class="hidden sm:inline">{t("backToApp")}</span>
        </a>
      </nav>
    </div>
    {#if showManagementNav && config}
      <div class="relative mx-auto w-full min-w-0 max-w-6xl lg:hidden">
        <div class="overflow-x-auto px-4 pb-2">
          <nav class="flex w-max gap-1" aria-label={t("accessHome")}>
            {#each navItems(config) as item (item.page)}
              <a
                href={item.href}
                class={linkClass(currentManagementPage === item.page, true)}
                aria-current={currentManagementPage === item.page
                  ? "page"
                  : undefined}
              >
                {item.label}
              </a>
            {/each}
          </nav>
        </div>
        <div
          aria-hidden="true"
          class="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-white dark:from-neutral-950"
        ></div>
      </div>
    {/if}
  </header>

  <div
    class={`mx-auto w-full max-w-6xl ${showManagementNav ? "lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-6" : ""}`}
  >
    {#if showManagementNav && config}
      <aside class="hidden px-4 py-6 lg:block">
        <nav class="sticky top-20 grid gap-1" aria-label={t("accessHome")}>
          {#each navItems(config) as item (item.page)}
            <a
              href={item.href}
              class={linkClass(currentManagementPage === item.page)}
              aria-current={currentManagementPage === item.page
                ? "page"
                : undefined}
            >
              {item.label}
            </a>
          {/each}
        </nav>
      </aside>
    {/if}
    <main class="w-full min-w-0 px-4 py-6">
      {#if error}
        <Alert variant="error">{error}</Alert>
      {:else if !config}
        <div class="grid gap-2 py-4" aria-label={t("loading")}>
          {#each [0, 1, 2, 3] as index (index)}
            <div
              class="h-16 animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900"
            ></div>
          {/each}
        </div>
      {:else if boot.page === "login"}
        <Login {config} {t} query={boot.query} onChanged={refresh} />
      {:else if boot.page === "join"}
        <Join {config} {t} query={boot.query} onChanged={refresh} />
      {:else if boot.page === "account"}
        <Account {config} {t} {locale} onChanged={refresh} />
      {:else if boot.page === "access"}
        <Access {config} {t} {locale} query={boot.query} id={detailId} />
      {:else if boot.page === "access-locks"}
        <AccessLocksPage {config} {t} />
      {:else if boot.page === "users"}
        <UsersPage {config} {t} id={detailId} />
      {:else if boot.page === "groups"}
        <GroupsPage {config} {t} id={detailId} />
      {:else if boot.page === "devices"}
        <DevicesPage {config} {t} {locale} id={detailId} />
      {:else if boot.page === "invites"}
        <InvitesPage {config} {t} {locale} id={detailId} />
      {:else if boot.page === "temporary-access"}
        <TemporaryAccessPage {config} {t} {locale} id={detailId} />
      {:else if boot.page === "tokens"}
        <TokensPage {config} {t} {locale} />
      {/if}
    </main>
  </div>
  {#if config}
    <ElevationDialog {config} {t} />
  {/if}
</div>
