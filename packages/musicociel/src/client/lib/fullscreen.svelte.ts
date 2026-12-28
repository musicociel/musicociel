let active = $state(false);

export const fullscreen = {
  get active() {
    return active;
  },
  get supported() {
    return (
      typeof document !== "undefined" &&
      Boolean(document.fullscreenEnabled) &&
      typeof document.documentElement.requestFullscreen === "function"
    );
  },
  async toggle(): Promise<void> {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (error) {
      console.warn("Could not change fullscreen mode", error);
    }
  },
  watch(): () => void {
    const update = () => (active = Boolean(document.fullscreenElement));
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  },
};
