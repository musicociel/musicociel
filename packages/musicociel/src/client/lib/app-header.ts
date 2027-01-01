export const APP_HEADER_CONTEXT = Symbol("musicociel.app-header");

export interface AppHeaderActionMenuItem {
  label: string;
  onclick: () => void;
}

export interface AppHeaderAction {
  icon: typeof import("@lucide/svelte").Play;
  label: string;
  iconOnly?: boolean;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  title?: string;
  onclick?: (event: MouseEvent) => void;
  menuItems?: AppHeaderActionMenuItem[];
}

export interface AppHeaderMenuActions {
  onCopyToLibrary?: () => void;
  onDownload?: () => void;
}

export interface AppHeaderContext {
  setTitle(title?: string): void;
  setActions(actions?: AppHeaderAction[]): void;
  setMenuActions(actions?: AppHeaderMenuActions): void;
}

export function isDisplayOutputRoute(routeId: string | null): boolean {
  return (
    routeId === "/obs" || routeId === "/display" || routeId === "/projector"
  );
}

export function isImmersiveRoute(routeId: string | null): boolean {
  return (
    isDisplayOutputRoute(routeId) ||
    routeId?.startsWith("/session/[room]") === true ||
    routeId === "/lib/[library]/song/[...path]" ||
    routeId?.startsWith("/lib/[library]/setlist/[...path]") === true ||
    routeId === "/lib/[library]/edit/[...path]" ||
    routeId === "/lib/[library]/daw/[...path]"
  );
}
