/**
 * @param {() => void} onEscape
 * @returns {(node: HTMLElement) => () => void}
 */
export function dismissDialogOnEscape(onEscape) {
  return (node) => {
    const handleKeydown = (/** @type {KeyboardEvent} */ event) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("[popover]:popover-open")) return;
      const dialogs = document.querySelectorAll(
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
