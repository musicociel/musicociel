<script lang="ts">
  import Login from "./Login.svelte";
  import Join from "./Join.svelte";
  import Account from "./Account.svelte";
  import Access from "./Access.svelte";
  import UsersPage from "./UsersPage.svelte";
  import GroupsPage from "./GroupsPage.svelte";
  import DevicesPage from "./DevicesPage.svelte";
  import InvitesPage from "./InvitesPage.svelte";
  import TemporaryAccessPage from "./TemporaryAccessPage.svelte";
  import {
    bootstrap,
    loadUiConfig,
    preferredLocale,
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

  void refresh();

  type ManagementPage =
    "access" | "users" | "groups" | "devices" | "invites" | "temporary-access";

  function navItems(current: UiConfig): Array<{
    page: ManagementPage;
    href: string;
    label: string;
  }> {
    const items: Array<{ page: ManagementPage; href: string; label: string }> =
      [];
    if (current.canManageAnyScope || current.isAdmin) {
      items.push({
        page: "access",
        href: "/auth/access",
        label: t("accessTitle"),
      });
    }
    if (current.isAdmin) {
      items.push(
        { page: "users", href: "/auth/users", label: t("users") },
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
    "access",
    "users",
    "groups",
    "devices",
    "invites",
    "temporary-access",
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
      class="mx-auto flex min-h-14 max-w-6xl items-center justify-between gap-3 px-4"
    >
      <a
        href="/auth/account"
        class="flex min-w-0 items-center gap-2 font-semibold"
      >
        {#if boot.branding.logoUrl}
          <img src={boot.branding.logoUrl} alt="" class="h-7 w-7 rounded" />
        {/if}
        <span class="truncate">{boot.branding.name}</span>
      </a>
      <nav
        class="flex items-center gap-2 text-sm"
        aria-label={t("accountTitle")}
      >
        {#if config?.user}
          <a
            class="rounded-md px-2 py-1 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            href="/auth/account"
            aria-current={boot.page === "account" ? "page" : undefined}
          >
            {t("accountTitle")}
          </a>
        {/if}
        <a
          class="rounded-md px-2 py-1 text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          href={boot.branding.homeUrl ?? "/"}
        >
          {t("backToApp")}
        </a>
      </nav>
    </div>
    {#if showManagementNav && config}
      <div
        class="mx-auto w-full min-w-0 max-w-6xl overflow-x-auto px-4 pb-2 lg:hidden"
      >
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
        <p
          role="alert"
          class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
        >
          {error}
        </p>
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
        <Access {config} {t} {locale} query={boot.query} />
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
      {/if}
    </main>
  </div>
</div>
