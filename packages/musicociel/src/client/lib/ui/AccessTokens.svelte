<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "#lib/paraglide/messages.js";
  import type { ScopeOption } from "../access-scopes.js";
  import { rightLabel } from "../rights-labels.js";
  import Button from "./Button.svelte";
  import GrantsEditor from "./GrantsEditor.svelte";

  interface TokenScope {
    scope: string;
    rights: string[];
  }

  interface PatRecord {
    id: string;
    prefix: string;
    label: string;
    scopes?: TokenScope[];
    created: string;
    expiresAt?: string;
    lastUsed?: string;
  }

  interface Props {
    scopeOptions: ScopeOption[];
  }

  let { scopeOptions }: Props = $props();
  let tokens = $state<PatRecord[]>([]);
  let loading = $state(true);
  let error = $state("");
  let label = $state("");
  let scopeMode = $state<"all" | "scoped">("all");
  let draftScopes = $state<TokenScope[]>([]);
  let createdSecret = $state("");
  let busy = $state(false);

  async function loadTokens() {
    loading = true;
    error = "";
    try {
      const response = await fetch("/api/auth/tokens", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      tokens = (await response.json()) as PatRecord[];
    } catch {
      error = m.error();
    } finally {
      loading = false;
    }
  }

  async function createToken(event: Event) {
    event.preventDefault();
    const scopes =
      scopeMode === "scoped"
        ? draftScopes.filter((s) => s.rights.length > 0)
        : undefined;
    if (scopeMode === "scoped" && (!scopes || scopes.length === 0)) {
      error = m.tokenScopedRights();
      return;
    }
    busy = true;
    error = "";
    createdSecret = "";
    try {
      const response = await fetch("/api/auth/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: label.trim(),
          ...(scopes && scopes.length > 0 ? { scopes } : {}),
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        error = body.error ?? m.error();
        return;
      }
      const data = (await response.json()) as { token: string };
      createdSecret = data.token;
      label = "";
      draftScopes = [];
      scopeMode = "all";
      await loadTokens();
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  async function revokeToken(id: string) {
    busy = true;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/tokens/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await loadTokens();
    } catch {
      error = m.error();
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    void loadTokens();
  });
</script>

<div class="grid gap-4">
  {#if error}
    <p
      role="alert"
      class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
    >
      {error}
    </p>
  {/if}

  {#if createdSecret}
    <div
      class="grid gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/50"
    >
      <p class="text-sm font-semibold text-amber-900 dark:text-amber-200">
        {m.tokenCreatedOnce()}
      </p>
      <code
        class="break-all rounded bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100"
      >
        {createdSecret}
      </code>
      <p class="text-xs text-amber-800 dark:text-amber-300">
        {m.tokenGitHint()}
      </p>
    </div>
  {/if}

  <form
    onsubmit={createToken}
    class="grid gap-3 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
  >
    <div class="flex flex-wrap gap-2">
      <input
        type="text"
        bind:value={label}
        placeholder={m.tokenLabelPlaceholder()}
        required
        class="min-h-10 flex-1 rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-800"
      />
      <Button type="submit" disabled={busy}>{m.createToken()}</Button>
    </div>
    {#if scopeOptions.length > 0}
      <div class="flex flex-wrap gap-4 text-sm">
        <label class="flex items-center gap-1.5">
          <input type="radio" bind:group={scopeMode} value="all" />
          <span>{m.tokenAllRights()}</span>
        </label>
        <label class="flex items-center gap-1.5">
          <input type="radio" bind:group={scopeMode} value="scoped" />
          <span>{m.tokenScopedRights()}</span>
        </label>
      </div>
      {#if scopeMode === "scoped"}
        <GrantsEditor
          {scopeOptions}
          grants={draftScopes}
          onchange={(next) => (draftScopes = next)}
          minGrants={0}
        />
      {/if}
    {/if}
  </form>

  {#if !loading && tokens.length === 0}
    <p class="text-sm text-neutral-600 dark:text-neutral-400">
      {m.noTokens()}
    </p>
  {:else}
    <div class="grid gap-2">
      {#each tokens as token (token.id)}
        <div
          class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div class="grid gap-0.5">
            <div class="flex items-center gap-2">
              <span
                class="font-semibold text-neutral-900 dark:text-neutral-100"
              >
                {token.label}
              </span>
              <code class="text-xs text-neutral-500">{token.prefix}…</code>
            </div>
            {#if token.scopes && token.scopes.length > 0}
              <p class="text-xs text-neutral-600 dark:text-neutral-400">
                {token.scopes
                  .map(
                    (s) =>
                      `${s.scope}: ${s.rights.map((r) => rightLabel(s.scope, r)).join(", ")}`,
                  )
                  .join(" · ")}
              </p>
            {:else}
              <p class="text-xs text-neutral-600 dark:text-neutral-400">
                {m.tokenAllRights()}
              </p>
            {/if}
          </div>
          <Button
            variant="danger"
            size="sm"
            disabled={busy}
            onclick={() => void revokeToken(token.id)}
          >
            {m.revokeToken()}
          </Button>
        </div>
      {/each}
    </div>
  {/if}
</div>
