<script lang="ts">
  import type { ComponentProps } from "svelte";
  import { Monitor, Save, Trash2, Users } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import SongListEditor from "#lib/SongListEditor.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Drawer from "@musicociel/ui/Drawer.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";

  type ListProps = ComponentProps<typeof SongListEditor>;

  interface Props extends Pick<
    ListProps,
    | "items"
    | "chordNames"
    | "canEdit"
    | "onSelect"
    | "onMakeCurrent"
    | "onEditOptions"
    | "onEditInline"
    | "onConvertToInline"
    | "onMove"
    | "onRemove"
    | "onAddSong"
    | "onAddInlineSong"
  > {
    open: boolean;
    onClose: () => void;
    message: string;
    ended: boolean;
    onOpenProjector: () => void;
    onSaveAsSetlist?: () => void;
    onManage?: () => void;
    onEndSession?: () => void;
  }

  let {
    open,
    onClose,
    message,
    ended,
    onOpenProjector,
    onSaveAsSetlist,
    onManage,
    onEndSession,
    canEdit,
    onAddSong,
    onAddInlineSong,
    ...list
  }: Props = $props();
</script>

<Drawer
  closeLabel={m.close()}
  {open}
  title={m.sessionPanel()}
  fullScreen
  {onClose}
>
  <div id="session-panel" class="grid min-w-0 gap-4">
    {#if message}
      <div class="relative h-0">
        <StatusOverlay loadingText={m.loading()} error={message} />
      </div>
    {/if}
    <SongListEditor
      {...list}
      {canEdit}
      disabled={ended}
      menuIdPrefix="plan-actions"
      emptyText={m.noPlan()}
      onAddSong={canEdit ? onAddSong : undefined}
      onAddInlineSong={canEdit ? onAddInlineSong : undefined}
    />

    <section
      class="grid gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800"
    >
      <h2
        class="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
      >
        {m.actions()}
      </h2>
      {#if onManage}
        <Button variant="secondary" icon={Users} onclick={onManage}>
          {m.sessionManage()}
        </Button>
      {/if}
      <Button
        variant="secondary"
        icon={Monitor}
        disabled={ended}
        onclick={onOpenProjector}
      >
        {m.openProjector()}
      </Button>
      {#if onSaveAsSetlist}
        <Button variant="secondary" icon={Save} onclick={onSaveAsSetlist}>
          {m.saveAsSetlist()}
        </Button>
      {/if}
      {#if onEndSession}
        <Button variant="danger" icon={Trash2} onclick={onEndSession}>
          {m.endSession()}
        </Button>
      {/if}
    </section>
  </div>
</Drawer>
