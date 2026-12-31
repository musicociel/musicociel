export const dialogFocusableSelector =
  'button:not([disabled]), summary, a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const inputSelector =
  "input:not([disabled]), select:not([disabled]), textarea:not([disabled])";

/** @param {HTMLElement} panel */
export function dialogFocusTarget(panel) {
  const explicit = panel.querySelector("[data-autofocus]");
  if (explicit instanceof HTMLElement) return explicit;
  const body = panel.querySelector("[data-dialog-body]") ?? panel;
  const input = body.querySelector(inputSelector);
  if (input instanceof HTMLElement) return input;
  const bodyFocusable = body.querySelector(dialogFocusableSelector);
  if (bodyFocusable instanceof HTMLElement) return bodyFocusable;
  const focusable = panel.querySelector(dialogFocusableSelector);
  return focusable instanceof HTMLElement ? focusable : panel;
}
