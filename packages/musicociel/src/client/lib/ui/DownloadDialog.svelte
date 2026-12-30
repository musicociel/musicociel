<script lang="ts">
  import { onMount } from "svelte";
  import { isSetlist } from "@musicociel/format";
  import { saveFileToDisk } from "@musicociel/repository";
  import { songFormat, type SongFormat } from "../../../core/index.js";
  import {
    inlineSetlistSongs,
    readLibraryFileBytes,
  } from "../library-transfer.js";
  import * as m from "../paraglide/messages.js";
  import {
    canConvertSongFormat,
    convertedPath,
    convertSong,
  } from "../song-convert.js";
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import ConversionWarnings from "./ConversionWarnings.svelte";
  import Modal from "@musicociel/ui/Modal.svelte";
  import SongFormatSelect from "./SongFormatSelect.svelte";

  interface Props {
    library: string;
    path: string;
    onClose: () => void;
  }

  let { library, path, onClose }: Props = $props();

  let bytes = $state.raw<Uint8Array>();
  let text = $state("");
  let original = $state<SongFormat>();
  let format = $state<SongFormat>("chordpro");
  let setlist = $state(false);
  let includeSongs = $state(false);
  let inlined = $state.raw<{ text: string; missing: number }>();
  let error = $state("");

  const conversion = $derived.by(() => {
    if (!original || format === original) return undefined;
    try {
      return convertSong(text, format);
    } catch {
      return null;
    }
  });
  const ready = $derived(
    Boolean(bytes) &&
      conversion !== null &&
      (!includeSongs || Boolean(inlined)),
  );

  onMount(async () => {
    try {
      const read = await readLibraryFileBytes(library, path);
      text = new TextDecoder().decode(read);
      setlist = isSetlist(text);
      if (!setlist) original = songFormat(path, text);
      if (original) format = original;
      bytes = read;
    } catch {
      error = m.error();
    }
  });

  async function toggleInclude() {
    if (!includeSongs || inlined) return;
    error = "";
    try {
      inlined = await inlineSetlistSongs(library, path, text);
    } catch {
      includeSongs = false;
      error = m.error();
    }
  }

  async function download(event: Event) {
    event.preventDefault();
    if (!bytes || !ready) return;
    const name = path.split("/").at(-1) ?? path;
    try {
      await saveFileToDisk(
        conversion ? convertedPath(name, format) : name,
        conversion?.content ?? (includeSongs ? inlined!.text : bytes),
      );
      onClose();
    } catch {
      error = m.error();
    }
  }
</script>

<Modal title={m.download()} {onClose}>
  <form class="grid gap-3" onsubmit={(event) => void download(event)}>
    <p class="break-all text-sm">{path}</p>
    {#if original && canConvertSongFormat(original)}
      <SongFormatSelect value={format} onChange={(value) => (format = value)} />
    {/if}
    {#if setlist}
      <label class="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          bind:checked={includeSongs}
          onchange={() => void toggleInclude()}
        />
        <span>{m.includeSongsInline()}</span>
      </label>
      {#if includeSongs && inlined?.missing}
        <Alert variant="warning">
          {m.inlineSongsMissing({ count: inlined.missing })}
        </Alert>
      {/if}
    {/if}
    <ConversionWarnings warnings={conversion?.warnings ?? []} />
    {#if conversion === null}
      <Alert>{m.conversionFailed()}</Alert>
    {/if}
    {#if error}
      <Alert>{error}</Alert>
    {/if}
    <div class="flex justify-end gap-2">
      <Button type="button" variant="secondary" onclick={onClose}>
        {m.cancel()}
      </Button>
      <Button type="submit" disabled={!ready}>{m.download()}</Button>
    </div>
  </form>
</Modal>
