<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { EllipsisVertical, Trash2 } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { authHeaders, libraryFileUrl } from "../api.js";
  import { IndexedDbPublicationStore } from "../storage.js";
  import Button from "./Button.svelte";
  import Drawer from "./Drawer.svelte";

  interface Props {
    library: string;
    path: string;
    baseCommit: string;
    kind: "song" | "setlist";
    onMessage: (message: string) => void;
  }

  let { library, path, baseCommit, kind, onMessage }: Props = $props();
  let busy = $state(false);
  let open = $state(false);
  let confirmOpen = $state(false);

  function requestDelete() {
    open = false;
    if (busy) return;
    if (!baseCommit) {
      onMessage(m.error());
      return;
    }
    confirmOpen = true;
  }

  async function removeFile() {
    if (busy) return;
    confirmOpen = false;
    busy = true;
    try {
      const response = await fetch(libraryFileUrl(library, path), {
        method: "DELETE",
        headers: authHeaders({ "X-Base-Commit": baseCommit }),
      });
      if (response.status === 409) {
        onMessage(m.conflict());
        return;
      }
      if (response.status === 403) {
        onMessage(m.forbidden());
        return;
      }
      if (response.status === 404) {
        onMessage(kind === "song" ? m.songNoLongerExists() : m.error());
        return;
      }
      if (!response.ok) {
        onMessage(m.error());
        return;
      }
      const store = new IndexedDbPublicationStore(library);
      try {
        await store.delete(path);
      } catch (cause) {
        console.warn("Could not evict deleted file from offline cache", cause);
      } finally {
        await store.close().catch(() => undefined);
      }
      await goto(resolve("/"));
    } catch {
      onMessage(m.error());
    } finally {
      busy = false;
    }
  }
</script>

<details class="relative" {open}>
  <summary
    class="flex min-h-10 min-w-10 list-none items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
    aria-label={m.actions()}
    title={m.actions()}
    onclick={(event) => {
      event.preventDefault();
      open = !open;
    }}
  >
    <EllipsisVertical size={20} aria-hidden="true" />
  </summary>
  {#if open}
    <div
      role="menu"
      class="absolute right-0 top-full z-30 mt-1 grid w-48 gap-1 rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
    >
      <button
        type="button"
        role="menuitem"
        disabled={busy}
        class="flex min-h-10 items-center gap-2 rounded-md px-3 text-left text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:text-red-300 dark:hover:bg-red-950"
        onclick={requestDelete}
      >
        <Trash2 size={16} aria-hidden="true" />
        {m.delete()}
      </button>
    </div>
  {/if}
</details>

<Drawer
  open={confirmOpen}
  title={kind === "song" ? m.deleteSong() : m.deleteSetlist()}
  onClose={() => (confirmOpen = false)}
>
  <div class="grid gap-4">
    <p class="text-sm text-neutral-700 dark:text-neutral-200">
      {kind === "song" ? m.confirmDeleteSong() : m.confirmDeleteSetlist()}
    </p>
    <div class="flex justify-end gap-2">
      <Button
        variant="secondary"
        disabled={busy}
        onclick={() => (confirmOpen = false)}
      >
        {m.cancel()}
      </Button>
      <Button
        variant="danger"
        disabled={busy}
        onclick={() => void removeFile()}
      >
        {m.delete()}
      </Button>
    </div>
  </div>
</Drawer>
