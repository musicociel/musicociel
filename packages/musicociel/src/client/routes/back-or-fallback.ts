import { afterNavigate, goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { folderFromParam, parentFolder } from "#lib/library-files";
import { libraryFolderHref } from "./library-routes.js";

export interface BackNavigationSource {
  routeId: string | null;
  params: Record<string, string | undefined> | null;
}

function sameNavigationParams(
  left: BackNavigationSource["params"],
  right: BackNavigationSource["params"],
): boolean {
  const keys = new Set([
    ...Object.keys(left ?? {}),
    ...Object.keys(right ?? {}),
  ]);
  return [...keys].every((key) => left?.[key] === right?.[key]);
}

export function structuralBackFallback(
  routeId: string | null,
  params: Record<string, string | undefined> | null,
): string | undefined {
  if (routeId === "/display-groups" || routeId === "/about")
    return resolve("/");
  if (routeId === "/lib/[library]/[...folder]") {
    const library = params?.library ?? "";
    if (!library) return resolve("/");
    const folder = folderFromParam(params?.folder ?? "");
    if (!folder) return resolve("/");
    return libraryFolderHref(library, parentFolder(folder));
  }
  return undefined;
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
  afterNavigate(({ from, to, type }) => {
    if (type === "enter" || !from) {
      source = undefined;
      return;
    }
    const sameRoute = from.route.id === to?.route.id;
    if (sameRoute && sameNavigationParams(from.params, to?.params ?? null))
      return;
    source = { routeId: from.route.id, params: from.params };
  });
  return () => {
    if (source && !preferFallback?.(source)) {
      history.back();
      return;
    }
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    void goto(fallbackHref(), { replaceState: true }).then(
      () => {
        source = undefined;
      },
      () => undefined,
    );
  };
}
