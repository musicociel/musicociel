<script lang="ts">
  import SearchCombobox, {
    type SearchComboboxItem,
  } from "@musicociel/ui/SearchCombobox.svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { authClient, subjectDisplayName, subjectSearchQuery } from "./api";
  import type { AuthUiMessages } from "./messages";

  interface DirectoryItem {
    subject: string;
    kind: string;
    name: string;
    details?: {
      stableId?: string;
    };
  }

  interface Props {
    label: string;
    kind?: string;
    scope?: string;
    selectedSubject?: string;
    onSelect: (item: DirectoryItem | undefined) => void;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let {
    label,
    kind,
    scope,
    selectedSubject = $bindable(""),
    onSelect,
    t,
  }: Props = $props();

  const subjects = new SvelteMap<string, DirectoryItem>();
  let query = $state("");
  let pickedLabel = "";

  $effect(() => {
    if (!selectedSubject && pickedLabel && query === pickedLabel) {
      query = "";
      pickedLabel = "";
    }
  });

  async function search(text: string): Promise<SearchComboboxItem[]> {
    const pseudoQuery = subjectSearchQuery(text, t);
    const queries = [
      ...new Set(pseudoQuery === text ? [text] : [pseudoQuery, text]),
    ];
    const responses = await Promise.all(
      queries.map((q) =>
        authClient.directory({
          q,
          ...(kind ? { kind } : {}),
          ...(scope ? { scope } : {}),
          limit: 8,
        }),
      ),
    );
    const seen: string[] = [];
    return responses
      .flatMap((result) => result.items)
      .filter((item) => {
        if (seen.includes(item.subject)) return false;
        seen.push(item.subject);
        return true;
      })
      .slice(0, 8)
      .map((item) => {
        subjects.set(item.subject, item);
        return {
          key: item.subject,
          label: subjectDisplayName(item, t),
          detail: item.details?.stableId
            ? `${item.details.stableId} · ${item.kind}`
            : item.kind,
        };
      });
  }

  function pick(item: SearchComboboxItem) {
    const subject = subjects.get(item.key);
    if (!subject) return;
    pickedLabel = item.label;
    selectedSubject = subject.subject;
    onSelect(subject);
  }
</script>

<SearchCombobox
  {label}
  loadingLabel={t("loading")}
  noResultsLabel={t("noResults")}
  {search}
  bind:query
  onPick={pick}
  onQueryChange={() => {
    selectedSubject = "";
    onSelect(undefined);
  }}
/>
