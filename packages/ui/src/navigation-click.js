/**
 * Runs enhanced same-tab navigation while preserving native anchor behavior
 * for modified clicks, non-primary buttons, and already-handled events.
 *
 * @param {MouseEvent} event
 * @param {() => void} navigate
 */
export function navigationClick(event, navigate) {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  )
    return;
  event.preventDefault();
  navigate();
}
