/** @param {HTMLElement} node */
export function autofocus(node) {
  requestAnimationFrame(() => node.focus());
}
