interface ScreenDetailedLike {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  isPrimary?: boolean;
}

interface ScreenDetailsLike {
  screens: ScreenDetailedLike[];
  currentScreen?: ScreenDetailedLike;
}

export async function openProjectorWindow(url: string): Promise<Window | null> {
  const win = globalThis.window as
    | (Window & { getScreenDetails?: () => Promise<ScreenDetailsLike> })
    | undefined;
  if (!win) return null;

  if (typeof win.getScreenDetails === "function") {
    try {
      const details = await win.getScreenDetails();
      const target =
        details.screens.find(
          (screen) => screen !== details.currentScreen && !screen.isPrimary,
        ) ?? details.screens.find((screen) => screen !== details.currentScreen);
      if (target) {
        const features = [
          "popup=yes",
          `left=${Math.round(target.availLeft)}`,
          `top=${Math.round(target.availTop)}`,
          `width=${Math.round(target.availWidth)}`,
          `height=${Math.round(target.availHeight)}`,
        ].join(",");
        const opened = win.open(url, "musicociel-projector", features);
        if (opened) return opened;
      }
    } catch {
      // Permission denied or unsupported; fall back to normal window.open.
    }
  }

  return win.open(url, "_blank", "noopener");
}
