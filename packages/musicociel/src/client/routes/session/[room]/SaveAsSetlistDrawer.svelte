<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import {
    getLibraries,
    hasLibraryRight,
    type ApiConfig,
    type LibraryHead,
  } from "#lib/api";
  import { buildInlineSessionEntry } from "#lib/current-list";
  import {
    getCurrentSession,
    showCurrentSessionToast,
  } from "#lib/current-session";
  import { isLocalLibraryId, localRepositories } from "#lib/local-repositories";
  import { repositories } from "#lib/repositories";
  import { newSetlistPath, setlistFromSessionPlan } from "#lib/setlist";
  import Button from "@musicociel/ui/Button.svelte";
  import Drawer from "@musicociel/ui/Drawer.svelte";
  import {
    isLibraryPlanEntry,
    type SessionPlanEntry,
  } from "../../../../protocol/index.js";

  interface Props {
    plan: SessionPlanEntry[];
    apiConfig: ApiConfig | undefined;
    onError: () => void;
  }

  let { plan, apiConfig, onError }: Props = $props();

  let isOpen = $state(false);
  let title = $state("");
  let library = $state("");
  let path = $state("setlists/session.musicociel");
  let saving = $state(false);
  let writableLibraries = $state<Array<{ id: string; label: string }>>([]);

  export async function open() {
    await repositories.init();
    const [remoteLibs] = await Promise.all([
      getLibraries().catch(() => [] as LibraryHead[]),
    ]);
    const writable: Array<{ id: string; label: string }> = [];
    for (const lib of remoteLibs) {
      if (
        apiConfig?.superuser ||
        apiConfig?.rights.server.includes("edit") ||
        hasLibraryRight(apiConfig?.rights.libraries, lib.name, "edit")
      ) {
        writable.push({ id: lib.name, label: lib.name });
      }
    }
    for (const local of localRepositories.listDescriptors({
      browserLibraries: true,
      localFiles: true,
    })) {
      if (local.canEdit) {
        writable.push({ id: local.id, label: local.name });
      }
    }
    writableLibraries = writable;
    library = writable[0]?.id ?? "";
    title = getCurrentSession()?.name || m.session();
    if (library) {
      const backend = await repositories.get(library);
      const files = backend ? await backend.list().catch(() => []) : [];
      path = newSetlistPath(files.map((f) => f.path));
    }
    isOpen = true;
  }

  async function confirmSaveAsSetlist() {
    if (!library || !path.trim() || saving) return;
    saving = true;
    try {
      const targetIsLocal = isLocalLibraryId(library);
      const inlineForLocal: Record<
        string,
        { type: "chordpro" | "opensong"; content: string }
      > = {};
      if (!targetIsLocal) {
        for (const entry of plan) {
          if (isLibraryPlanEntry(entry) && isLocalLibraryId(entry.library)) {
            const inlineEntry = await buildInlineSessionEntry(entry.id, {
              library: entry.library,
              path: entry.path,
              title: entry.title,
              artist: entry.artist,
            });
            if (inlineEntry.leadsheet) {
              inlineForLocal[`${entry.library}\0${entry.path}`] =
                inlineEntry.leadsheet;
            }
          }
        }
      }
      const yaml = setlistFromSessionPlan({
        title: title,
        targetLibrary: library,
        targetSetlistPath: path.trim(),
        plan: plan,
        inlineForLocal,
      });
      const backend = await repositories.get(library, {
        access: "write",
      });
      if (!backend) throw new Error(m.forbidden());
      await backend.write([{ path: path.trim(), content: yaml }], {
        message: `Save session as setlist ${path.trim()}`,
      });
      isOpen = false;
      showCurrentSessionToast({
        message: m.setlistSaved(),
        href: `/lib/${encodeURIComponent(library)}/setlist/${path
          .trim()
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`,
        linkLabel: title || m.setlist(),
      });
    } catch {
      onError();
    } finally {
      saving = false;
    }
  }
</script>

<Drawer
  closeLabel={m.close()}
  open={isOpen}
  title={m.saveAsSetlistTitle()}
  onClose={() => (isOpen = false)}
>
  <div class="grid gap-4">
    {#if writableLibraries.length === 0}
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {m.noWritableLibraries()}
      </p>
    {:else}
      <label class="grid gap-1">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.listTitle()}
        </span>
        <input
          type="text"
          bind:value={title}
          placeholder={m.setlist()}
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 focus:border-brand-600 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus:border-brand-400"
        />
      </label>
      <label class="grid gap-1">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.targetLibrary()}
        </span>
        <select
          bind:value={library}
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
        >
          {#each writableLibraries as lib (lib.id)}
            <option value={lib.id}>{lib.label}</option>
          {/each}
        </select>
      </label>
      <label class="grid gap-1">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.path()}
        </span>
        <input
          type="text"
          bind:value={path}
          placeholder={m.setlistPath()}
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 focus:border-brand-600 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus:border-brand-400"
        />
      </label>
      <div class="flex justify-end gap-2">
        <Button variant="secondary" onclick={() => (isOpen = false)}>
          {m.cancel()}
        </Button>
        <Button
          variant="primary"
          disabled={saving || !library || !path.trim()}
          onclick={() => void confirmSaveAsSetlist()}
        >
          {m.save()}
        </Button>
      </div>
    {/if}
  </div>
</Drawer>
