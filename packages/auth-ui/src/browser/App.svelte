<script lang="ts">
  import Login from "./Login.svelte";
  import Join from "./Join.svelte";
  import Account from "./Account.svelte";
  import Access from "./Access.svelte";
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
</script>

<div class="min-h-dvh">
  <header
    class="border-b border-neutral-200 bg-white/90 dark:border-neutral-800 dark:bg-neutral-950/90"
  >
    <div
      class="mx-auto flex min-h-14 max-w-5xl items-center justify-between gap-3 px-4"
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
      <nav class="flex items-center gap-2 text-sm">
        {#if config?.user}
          <a
            class="rounded-md px-2 py-1 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            href="/auth/account"
          >
            {t("accountTitle")}
          </a>
          {#if config.canManageAnyScope || config.isAdmin}
            <a
              class="rounded-md px-2 py-1 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              href="/auth/access"
            >
              {t("accessTitle")}
            </a>
          {/if}
        {/if}
        <a
          class="rounded-md px-2 py-1 text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          href={boot.branding.homeUrl ?? "/"}
        >
          {t("backToApp")}
        </a>
      </nav>
    </div>
  </header>
  <main class="mx-auto w-full max-w-5xl px-4 py-6">
    {#if error}
      <p
        role="alert"
        class="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
      >
        {error}
      </p>
    {:else if !config}
      <p class="py-10 text-center text-sm text-neutral-500">{t("loading")}</p>
    {:else if boot.page === "login"}
      <Login {config} {t} query={boot.query} onChanged={refresh} />
    {:else if boot.page === "join"}
      <Join {config} {t} query={boot.query} onChanged={refresh} />
    {:else if boot.page === "account"}
      <Account {config} {t} {locale} onChanged={refresh} />
    {:else if boot.page === "access"}
      <Access {config} {t} {locale} query={boot.query} />
    {/if}
  </main>
</div>
