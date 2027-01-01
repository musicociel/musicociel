<script lang="ts">
  import { beforeNavigate, goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page, updated } from "$app/state";
  import { onMount, setContext } from "svelte";
  import { resolveReference } from "@musicociel/format";
  import "../lib/app.css";
  import {
    APP_HEADER_CONTEXT,
    isDisplayOutputRoute,
    isImmersiveRoute,
    type AppHeaderAction,
    type AppHeaderContext,
    type AppHeaderMenuActions,
  } from "#lib/app-header";
  import * as m from "#lib/paraglide/messages.js";
  import { appLinkParams, loadUiConfig } from "#lib/api";
  import {
    handleLaunchedFiles,
    installLaunchQueueConsumer,
    type LaunchNavigationTarget,
  } from "#lib/file-launch";
  import { pickLocalFiles } from "@musicociel/repository";
  import { connectivityState } from "#lib/connectivity.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import { refreshGlobalSearchIndex } from "#lib/global-search-index.svelte";
  import CurrentSessionToast from "#lib/CurrentSessionToast.svelte";
  import GlobalPlaybackMiniPlayer from "#lib/GlobalPlaybackMiniPlayer.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import ExperimentalWarningBanner from "#lib/ui/ExperimentalWarningBanner.svelte";
  import Alert from "@musicociel/ui/Alert.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import Menu from "@musicociel/ui/Menu.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import { menuItemClass } from "@musicociel/ui/menu-classes.js";
  import { confirmState } from "#lib/confirm.svelte";
  import ElevationDialog from "#lib/ElevationDialog.svelte";
  import { replayElevatedRequest } from "#lib/elevation";
  import { watchTheme } from "#lib/theme";
  import {
    structuralBackFallback,
    useBackOrFallback,
  } from "./back-or-fallback.js";

  let { children } = $props();
  let globalSearchOpen = $state(false);
  let launchFailed = $state(false);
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
    projector || isDisplayOutputRoute(page.route.id),
  );
  const routeId = $derived(page.route.id ?? null);
  const immersivePage = $derived(isImmersiveRoute(routeId));
  const isHome = $derived(routeId === "/");
  const backFallback = $derived(structuralBackFallback(routeId, page.params));
  const goBack = useBackOrFallback(() => backFallback ?? resolve("/"));
  const showBack = $derived(!isHome && Boolean(backFallback));
  const routeTitle = $derived.by(() => {
    if (isHome) return m.appName();
    if (routeId === "/about") return m.aboutMusicociel();
    if (routeId === "/lib/[library]/edit/[...path]") return m.edit();
    if (routeId === "/lib/[library]/setlist/[...path]") return m.setlist();
    if (routeId === "/display-groups") return m.displayGroupsTitle();
    if (routeId === "/lib/[library]/[...folder]")
      return page.params.library ?? "";
    return m.appName();
  });
  const pageTitle = $derived(headerTitle ?? routeTitle);
  const ownsGlobalSearch = $derived(
    routeId === "/session/[room]" ||
      routeId === "/lib/[library]/song/[...path]" ||
      routeId === "/lib/[library]/setlist/[...path]",
  );
  const showLayoutGlobalSearch = $derived(
    !ownsGlobalSearch && !projector && !isDisplayOutputRoute(routeId),
  );
  beforeNavigate(({ willUnload, to }) => {
    if (updated.current && !willUnload && to?.url) {
      window.location.href = to.url.href;
    }
  });
  onMount(() => {
    let searchIndexFrame = window.requestAnimationFrame(() => {
      searchIndexFrame = window.requestAnimationFrame(() => {
        if (!isDisplayOutputRoute(page.route.id) && !projector)
          void refreshGlobalSearchIndex();
      });
    });
    void replayElevatedRequest().then((replayed) => {
      if (replayed) window.location.reload();
    });
    const handlePreloadError = (event: Event) => {
      event.preventDefault();
      if (window.sessionStorage.getItem(preloadReloadKey) === "1") return;
      window.sessionStorage.setItem(preloadReloadKey, "1");
      window.location.reload();
    };
    window.addEventListener("vite:preloadError", handlePreloadError);
    const unwatchTheme = watchTheme();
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
    installLaunchQueueConsumer(openLaunchTarget, {
      onError: (error) => {
        console.error("Could not open the launched file", error);
        launchFailed = true;
      },
      isEnabled: async () => {
        try {
          return (await loadUiConfig()).features.localFiles;
        } catch {
          return true;
        }
      },
    });
    return () => {
      window.cancelAnimationFrame(searchIndexFrame);
      unwatchTheme();
      window.removeEventListener("vite:preloadError", handlePreloadError);
    };
  });

  async function openLaunchTarget(target: LaunchNavigationTarget) {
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
  }

  async function pickLaunchedFile() {
    try {
      const handles = await pickLocalFiles();
      if (!handles?.length) return;
      const target = await handleLaunchedFiles(handles);
      launchFailed = false;
      if (target) await openLaunchTarget(target);
    } catch (error) {
      console.error("Could not open the picked file", error);
      launchFailed = true;
    }
  }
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
  <div class="flex h-dvh flex-col overflow-hidden">
    {#if !isDisplayOutputRoute(routeId)}
      <ExperimentalWarningBanner />
    {/if}
    <main id="main" class="min-h-0 flex-1 overflow-hidden">
      {@render children()}
    </main>
    <GlobalPlaybackMiniPlayer />
  </div>
{:else}
  <a class="skip-link" href="#main">{m.skipToContent()}</a>
  <div
    class="flex h-dvh flex-col overflow-hidden bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
  >
    <PageHeader
      class="sm:gap-2 sm:px-3"
      start={{
        onBack: showBack ? goBack : undefined,
        backHref: backFallback ?? resolve("/"),
      }}
    >
      <h1
        class="min-w-0 flex-1 truncate text-base font-semibold tracking-tight"
      >
        {pageTitle}
      </h1>
      {#if headerActions.length}
        <div class="flex shrink-0 items-center gap-1">
          {#each headerActions as action (action.label)}
            {#if action.menuItems?.length && !action.disabled}
              <Menu
                label={action.label}
                title={action.title ?? action.label}
                class="inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-brand-500 sm:px-3 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
              >
                {#snippet trigger()}
                  <action.icon size={16} aria-hidden="true" />
                  <span class="sr-only sm:not-sr-only">{action.label}</span>
                {/snippet}
                {#each action.menuItems as item (item.label)}
                  <button
                    type="button"
                    class={menuItemClass}
                    onclick={item.onclick}
                  >
                    {item.label}
                  </button>
                {/each}
              </Menu>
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
    </PageHeader>
    <ExperimentalWarningBanner />
    <main
      id="main"
      class="min-h-0 flex-1 overflow-auto overscroll-contain"
      tabindex="-1"
    >
      {@render children()}
    </main>
    <GlobalPlaybackMiniPlayer />
  </div>
{/if}

{#if showLayoutGlobalSearch}
  <GlobalSearch showTrigger={false} bind:open={globalSearchOpen} />
{/if}

{#if launchFailed}
  <div class="fixed inset-x-2 bottom-2 z-[60] mx-auto max-w-lg shadow-xl">
    <Alert class="grid gap-2">
      <p>{m.launchFileError()}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="secondary"
          onclick={() => (launchFailed = false)}
        >
          {m.close()}
        </Button>
        <Button size="sm" onclick={() => void pickLaunchedFile()}>
          {m.openLocalFile()}
        </Button>
      </div>
    </Alert>
  </div>
{/if}

{#if confirmState.pending}
  <ConfirmDialog
    cancelLabel={m.cancel()}
    title={confirmState.pending.title}
    message={confirmState.pending.message}
    confirmLabel={confirmState.pending.confirmLabel}
    danger={confirmState.pending.danger ?? true}
    onConfirm={() => confirmState.pending?.settle(true)}
    onCancel={() => confirmState.pending?.settle(false)}
  />
{/if}

<ElevationDialog />
