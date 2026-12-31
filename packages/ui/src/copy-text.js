function legacyCopyAvailable() {
  try {
    return (
      typeof document.execCommand === "function" &&
      typeof document.queryCommandSupported === "function" &&
      document.queryCommandSupported("copy")
    );
  } catch {
    return false;
  }
}

export function copyTextAvailable() {
  return (
    (typeof navigator !== "undefined" &&
      typeof navigator.clipboard?.writeText === "function") ||
    (typeof document !== "undefined" && legacyCopyAvailable())
  );
}

/** @param {string} value */
export async function copyText(value) {
  if (typeof navigator.clipboard?.writeText === "function") {
    await navigator.clipboard.writeText(value);
    return;
  }
  if (!legacyCopyAvailable()) throw new Error("copy_unavailable");
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.append(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("copy_failed");
}
