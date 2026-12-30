import { afterNavigate, goto } from "$app/navigation";

export interface BackNavigationSource {
  routeId: string | null;
  params: Record<string, string | undefined> | null;
}

/**
 * Returns browser history when this page was reached inside the app,
 * and otherwise replaces the current entry with its structural parent.
 */
export function useBackOrFallback(
  fallbackHref: () => string,
  preferFallback?: (source: BackNavigationSource) => boolean,
): () => void {
  let source: BackNavigationSource | undefined;
  afterNavigate(({ from, type }) => {
    source =
      type !== "enter" && from
        ? { routeId: from.route.id, params: from.params }
        : undefined;
  });
  return () => {
    if (source && !preferFallback?.(source)) history.back();
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    else void goto(fallbackHref(), { replaceState: true });
  };
}
