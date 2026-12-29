<script lang="ts">
  import { getContext } from "svelte";
  import { page } from "$app/state";
  import * as m from "#lib/paraglide/messages.js";
  import HeaderStart from "#lib/HeaderStart.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";
  import InlineSongEditor from "./InlineSongEditor.svelte";
  import {
    INLINE_EDITING,
    NEW_ENTRY,
    type InlineEditing,
  } from "./inline-editing.js";
  import { useReturnToParent } from "./return-to-parent.js";

  interface Props {
    parentRouteId: string;
    parentHref: string;
  }

  let { parentRouteId, parentHref }: Props = $props();

  const editing = getContext<InlineEditing>(INLINE_EDITING);
  const id = $derived(page.params.entry ?? "");
  const entry = $derived(editing.entry(id));
  const available = $derived(
    editing.canEdit && (id === NEW_ENTRY || Boolean(entry?.leadsheet)),
  );
  // svelte-ignore state_referenced_locally
  const leave = useReturnToParent(parentRouteId, () => parentHref);
</script>

{#if editing.ready && available}
  {#key id}
    <InlineSongEditor
      initialTitle={entry?.title}
      initialLeadsheet={entry?.leadsheet}
      closeHref={parentHref}
      onClose={leave}
      onSave={(values) => {
        editing.save(id, values);
        leave();
      }}
    />
  {/key}
{:else}
  <div class="relative flex h-dvh min-h-0 flex-col">
    <header class="flex h-11 shrink-0 items-center gap-1 px-2 md:h-12">
      <HeaderStart />
      <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
      <a class="ml-auto text-sm underline" href={parentHref}>{m.cancel()}</a>
    </header>
    <div class="relative min-h-0 flex-1">
      <StatusOverlay
        loadingText={m.loading()}
        loading={!editing.ready}
        error={editing.ready ? m.error() : ""}
      />
    </div>
  </div>
{/if}
