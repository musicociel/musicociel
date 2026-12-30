<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import type { PatInfo } from "@musicociel/auth/client";
  import { authClient, formatAuthUiDateTime, type UiConfig } from "./api";
  import PatScopes from "./PatScopes.svelte";
  import { authUiErrorText, type Translate } from "./page-utils";

  interface Props {
    config: UiConfig;
    locale: string;
    t: Translate;
  }

  let { config, locale, t }: Props = $props();

  let tokens = $state<PatInfo[]>([]);
  let query = $state("");
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");
  let busy = $state(false);
  let pendingToken = $state<PatInfo | undefined>();

  const filteredTokens = $derived.by(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return tokens;
    return tokens.filter((token) =>
      [token.label, token.userName ?? "", token.prefix]
        .join("\n")
        .toLowerCase()
        .includes(normalized),
    );
  });

  function fail(cause: unknown) {
    error = authUiErrorText(t, cause);
  }

  async function load() {
    loading = true;
    error = "";
    try {
      tokens = await authClient.listTokens({ all: true });
    } catch (cause) {
      fail(cause);
      tokens = [];
    } finally {
      loading = false;
    }
  }

  async function revokeToken() {
    const token = pendingToken;
    if (!token) return;
    pendingToken = undefined;
    busy = true;
    error = "";
    notice = "";
    try {
      await authClient.deleteToken(token.id);
      notice = t("tokenRevoked");
      await load();
    } catch (cause) {
      fail(cause);
    } finally {
      busy = false;
    }
  }

  void load();
</script>

<div class="grid gap-5">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="text-2xl font-semibold">{t("personalAccessTokens")}</h1>
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {t("adminTokensDescription")}
      </p>
    </div>
  </div>

  {#if error}<Alert variant="error">{error}</Alert>{/if}
  {#if notice}<Alert variant="success">{notice}</Alert>{/if}

  {#if !config.isAdmin}
    <Alert variant="error">{t("serverAdminOnly")}</Alert>
  {:else}
    <Card>
      <div class="grid gap-4">
        <input
          class={inputClass}
          bind:value={query}
          placeholder={t("searchTokens")}
          aria-label={t("searchTokens")}
        />
        {#if loading}
          <div class="grid gap-2" aria-label={t("loading")}>
            {#each [0, 1, 2] as index (index)}
              <div
                class="h-16 animate-pulse rounded-lg bg-neutral-100 dark:bg-neutral-900"
              ></div>
            {/each}
          </div>
        {:else if filteredTokens.length === 0}
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {t("noTokens")}
          </p>
        {:else}
          <ul class="grid gap-2">
            {#each filteredTokens as token (token.id)}
              <li
                class="grid gap-3 rounded-lg border border-neutral-200 p-3 sm:grid-cols-[minmax(0,1fr)_auto] dark:border-neutral-700"
              >
                <div class="grid min-w-0 gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <p class="truncate font-medium">{token.label}</p>
                    <Badge>{token.userName ?? token.userId}</Badge>
                  </div>
                  <p class="text-xs text-neutral-500 dark:text-neutral-400">
                    {token.prefix}… · {t("created")}
                    {formatAuthUiDateTime(
                      token.created,
                      locale,
                    )}{token.expiresAt
                      ? ` · ${t("expires")} ${formatAuthUiDateTime(token.expiresAt, locale)}`
                      : ""}{token.lastUsed
                      ? ` · ${t("lastUsed")} ${formatAuthUiDateTime(token.lastUsed, locale)}`
                      : ""}
                  </p>
                  <PatScopes scopes={token.scopes} {config} {t} />
                </div>
                <div class="flex items-start">
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onclick={() => (pendingToken = token)}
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

{#if pendingToken}
  <ConfirmDialog
    title={t("revoke")}
    message={t("confirmRevokeToken", { name: pendingToken.label })}
    confirmLabel={t("revoke")}
    cancelLabel={t("cancel")}
    {busy}
    onCancel={() => (pendingToken = undefined)}
    onConfirm={() => void revokeToken()}
  />
{/if}
