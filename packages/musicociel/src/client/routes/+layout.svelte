<script lang="ts">
  import { beforeNavigate, goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page, updated } from "$app/state";
  import { onMount, setContext } from "svelte";
  import { resolveReference } from "@musicociel/format";
  import "../lib/app.css";
  import {
    APP_HEADER_CONTEXT,
    isImmersiveRoute,
    type AppHeaderAction,
    type AppHeaderContext,
    type AppHeaderMenuActions,
  } from "#lib/app-header";
  import * as m from "#lib/paraglide/messages.js";
  import { appLinkParams, loadUiConfig } from "#lib/api";
  import { installLaunchQueueConsumer } from "#lib/file-launch";
  import { connectivityState } from "#lib/connectivity.svelte";
  import HeaderStart from "#lib/HeaderStart.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import CurrentSessionToast from "#lib/CurrentSessionToast.svelte";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";

  let { children } = $props();
  let globalSearchOpen = $state(false);
  let headerTitle = $state<string | undefined>();
  let headerActions = $state<AppHeaderAction[]>([]);
  let headerMenuActions = $state<AppHeaderMenuActions>({});
  const preloadReloadKey = "musicociel.preload-reload";
  setContext<AppHeaderContext>(APP_HEADER_CONTEXT, {
    setTitle(title) {
      headerTitle = title;
    },
    setActions(actions) {
      headerActions = actions ?? [];
    },
    setMenuActions(actions) {
      headerMenuActions = actions ?? {};
    },
  });
  const projector = $derived(
    page.route.id === "/projector" ||
      appLinkParams(page.url.hash).get("display") === "projector",
  );
  const hideGlobalToast = $derived(
    projector || page.route.id === "/obs" || page.route.id === "/display",
  );
  const routeId = $derived(page.route.id ?? null);
  const immersivePage = $derived(isImmersiveRoute(routeId));
  const isHome = $derived(routeId === "/");
  const routeTitle = $derived.by(() => {
    if (isHome) return m.home();
    if (routeId === "/login") return m.signIn();
    if (routeId === "/join") return m.joinSession();
    if (routeId === "/devices") return m.access();
    if (routeId === "/lib/[library]/edit/[...path]") return m.edit();
    if (routeId === "/lib/[library]/setlist/[...path]") return m.setlist();
    return m.appName();
  });
  const pageTitle = $derived(headerTitle ?? routeTitle);
  const ownsGlobalSearch = $derived(
    isHome ||
      routeId === "/session/[room]" ||
      routeId === "/lib/[library]/song/[...path]" ||
      routeId === "/lib/[library]/setlist/[...path]",
  );
  const showLayoutGlobalSearch = $derived(
    !ownsGlobalSearch &&
      !projector &&
      routeId !== "/obs" &&
      routeId !== "/display",
  );
  beforeNavigate(({ willUnload, to }) => {
    if (updated.current && !willUnload && to?.url) {
      window.location.href = to.url.href;
    }
  });
  onMount(() => {
    const handlePreloadError = (event: Event) => {
      event.preventDefault();
      if (window.sessionStorage.getItem(preloadReloadKey) === "1") return;
      window.sessionStorage.setItem(preloadReloadKey, "1");
      window.location.reload();
    };
    window.addEventListener("vite:preloadError", handlePreloadError);
    if (window.sessionStorage.getItem(preloadReloadKey) === "1")
      window.sessionStorage.removeItem(preloadReloadKey);
    if (
      "serviceWorker" in navigator &&
      (location.protocol === "https:" || location.hostname === "localhost")
    )
      void navigator.serviceWorker
        .register("/service-worker.js")
        .catch((error: unknown) =>
          console.error("Could not register the service worker", error),
        );
    installLaunchQueueConsumer(
      async (target) => {
        if (target.classification.kind === "setlist") {
          await goto(
            resolve("/lib/[library]/setlist/[...path]", {
              library: target.library,
              path: target.path,
            }),
          );
          return;
        }
        if (target.classification.kind === "song") {
          await goto(
            resolve("/lib/[library]/song/[...path]", {
              library: target.library,
              path: target.path,
            }),
          );
          return;
        }
        if (
          target.classification.kind === "arrangement" &&
          target.openedInMountedFolder &&
          target.classification.leadsheet
        ) {
          try {
            const leadsheetPath = resolveReference(
              target.path,
              target.classification.leadsheet,
            );
            await goto(
              resolve("/lib/[library]/song/[...path]", {
                library: target.library,
                path: leadsheetPath,
              }),
            );
            return;
          } catch {
            // Fall through to home when the leadsheet reference cannot be resolved.
          }
        }
        await goto(resolve("/"));
      },
      {
        isEnabled: async () => {
          try {
            return (await loadUiConfig()).features.localFiles;
          } catch {
            return true;
          }
        },
      },
    );
    return () =>
      window.removeEventListener("vite:preloadError", handlePreloadError);
  });
</script>

<svelte:head>
  <meta name="theme-color" content="#7e22ce" />
</svelte:head>

{#if !hideGlobalToast}
  <CurrentSessionToast />
{/if}

{#if projector}
  {@render children()}
{:else if immersivePage}
  <main id="main" class="h-dvh min-h-0 overflow-hidden">
    {@render children()}
  </main>
{:else}
  <a class="skip-link" href="#main">{m.skipToContent()}</a>
  <div
    class="flex h-dvh flex-col overflow-hidden bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
  >
    <header
      class="z-20 flex h-11 shrink-0 items-center gap-1 border-b border-neutral-200 bg-white px-2 dark:border-neutral-800 dark:bg-neutral-900 sm:gap-2 sm:px-3 md:h-12 md:px-4"
    >
      <HeaderStart />
      <h1
        class="min-w-0 flex-1 truncate text-base font-semibold tracking-tight"
      >
        {pageTitle}
      </h1>
      {#if headerActions.length}
        <div class="flex shrink-0 items-center gap-1">
          {#each headerActions as action (action.label)}
            {#if action.menuItems?.length && !action.disabled}
              <details class="relative shrink-0">
                <summary
                  class="inline-flex min-h-9 cursor-pointer list-none items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-brand-500 sm:px-3 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
                  aria-label={action.label}
                  title={action.title ?? action.label}
                >
                  <action.icon size={16} aria-hidden="true" />
                  <span class="sr-only sm:not-sr-only">{action.label}</span>
                </summary>
                <div
                  class="absolute right-0 top-full z-30 mt-1 grid min-w-44 gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                >
                  {#each action.menuItems as item (item.label)}
                    <button
                      type="button"
                      class="flex min-h-10 items-center rounded-md px-3 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                      onclick={(event) => {
                        (
                          event.currentTarget.closest(
                            "details",
                          ) as HTMLDetailsElement | null
                        )?.removeAttribute("open");
                        item.onclick();
                      }}
                    >
                      {item.label}
                    </button>
                  {/each}
                </div>
              </details>
            {:else if action.iconOnly}
              <IconButton
                icon={action.icon}
                label={action.label}
                disabled={action.disabled}
                onclick={action.onclick}
                class="h-9 min-h-9 w-9 min-w-9"
              />
            {:else}
              <Button
                variant={action.variant}
                size="sm"
                icon={action.icon}
                disabled={action.disabled}
                title={action.title ?? action.label}
                onclick={action.onclick}
                class="max-sm:px-2 sm:px-3"
              >
                <span class="sr-only sm:not-sr-only">{action.label}</span>
              </Button>
            {/if}
          {/each}
        </div>
      {/if}
      <div class="flex h-10 w-8 shrink-0 items-center justify-center sm:w-20">
        {#if connectivityState.server === "offline"}
          <span
            class="h-2 w-2 rounded-full bg-red-500 sm:hidden"
            role="status"
            aria-label={m.offline()}
          ></span>
          <Badge variant="danger" class="hidden sm:inline-flex">
            {m.offline()}
          </Badge>
        {/if}
      </div>
      <MoreMenu
        onCopyToLibrary={headerMenuActions.onCopyToLibrary}
        onDownload={headerMenuActions.onDownload}
      />
    </header>
    <main
      id="main"
      class="min-h-0 flex-1 overflow-auto overscroll-contain"
      tabindex="-1"
    >
      {@render children()}
    </main>
  </div>
{/if}

{#if showLayoutGlobalSearch}
  <GlobalSearch showTrigger={false} bind:open={globalSearchOpen} />
{/if}
