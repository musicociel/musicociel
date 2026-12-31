<script lang="ts">
  import SearchCombobox, {
    type SearchComboboxItem,
  } from "@musicociel/ui/SearchCombobox.svelte";
  import * as m from "#lib/paraglide/messages.js";

  interface LibraryOption {
    id: string;
    label: string;
  }

  interface Props {
    label: string;
    libraries: LibraryOption[];
    value?: string;
  }

  let { label, libraries, value = $bindable("") }: Props = $props();
  let query = $state("");
  let lastValue = $state("");

  function labelFor(id: string): string {
    return libraries.find((library) => library.id === id)?.label ?? id;
  }

  $effect(() => {
    if (value === lastValue) return;
    query = value ? labelFor(value) : "";
    lastValue = value;
  });

  function search(text: string): Promise<SearchComboboxItem[]> {
    const needle = text.trim().toLowerCase();
    return Promise.resolve(
      libraries
        .filter(
          (library) =>
            library.label.toLowerCase().includes(needle) ||
            library.id.toLowerCase().includes(needle),
        )
        .slice(0, 8)
        .map((library) => ({
          key: library.id,
          label: library.label,
          detail: library.label === library.id ? undefined : library.id,
        })),
    );
  }

  function pick(item: SearchComboboxItem) {
    value = item.key;
    lastValue = item.key;
    query = item.label;
  }
</script>

<SearchCombobox
  {label}
  loadingLabel={m.loading()}
  noResultsLabel={m.noResults()}
  {search}
  onPick={pick}
  bind:query
  onQueryChange={() => {
    value = "";
    lastValue = "";
  }}
/>
