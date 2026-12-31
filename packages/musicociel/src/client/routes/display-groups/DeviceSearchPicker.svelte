<script lang="ts">
  import SearchCombobox, {
    type SearchComboboxItem,
  } from "@musicociel/ui/SearchCombobox.svelte";
  import { SvelteMap } from "svelte/reactivity";
  import * as m from "#lib/paraglide/messages.js";

  export interface DisplayDeviceSearchResult {
    id: string;
    code: string;
    label: string;
  }

  interface Props {
    label: string;
    exclude?: readonly string[];
    onPick: (device: DisplayDeviceSearchResult) => void;
  }

  let { label, exclude = [], onPick }: Props = $props();

  interface DeviceRow {
    device: DisplayDeviceSearchResult;
  }

  const devices = new SvelteMap<string, DisplayDeviceSearchResult>();

  async function search(text: string): Promise<SearchComboboxItem[]> {
    const params = new URLSearchParams({ q: text, offset: "0", limit: "8" });
    const response = await fetch(`/api/auth/devices?${params}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("device_search_failed");
    const page = (await response.json()) as { items?: DeviceRow[] };
    return (page.items ?? [])
      .map((row) => row.device)
      .filter((device) => !exclude.includes(device.id))
      .map((device) => {
        devices.set(device.id, device);
        return { key: device.id, label: device.label, detail: device.code };
      });
  }

  function pick(item: SearchComboboxItem) {
    const device = devices.get(item.key);
    if (device) onPick(device);
  }
</script>

<SearchCombobox
  {label}
  loadingLabel={m.loading()}
  noResultsLabel={m.noResults()}
  {search}
  onPick={pick}
  clearOnPick
/>
