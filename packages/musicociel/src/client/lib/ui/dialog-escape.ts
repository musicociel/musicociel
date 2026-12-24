export function dismissDialogOnEscape(
  onEscape: () => void,
): (node: HTMLElement) => () => void {
  return (node) => {
    const handleKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("[popover]:popover-open")) return;
      const dialogs = document.querySelectorAll<HTMLElement>(
        '[role="dialog"][aria-modal="true"]',
      );
      if (dialogs.item(dialogs.length - 1) !== node) return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    };
    window.addEventListener("keydown", handleKeydown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeydown, true);
  };
}
