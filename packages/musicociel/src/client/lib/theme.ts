export type ThemePreference = "system" | "light" | "dark";

const storageKey = "musicociel.theme";

export function themePreference(): ThemePreference {
  const saved = localStorage.getItem(storageKey);
  return saved === "light" || saved === "dark" ? saved : "system";
}

function applyTheme(): void {
  const preference = themePreference();
  const dark =
    preference === "dark" ||
    (preference === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function setThemePreference(preference: ThemePreference): void {
  localStorage.setItem(storageKey, preference);
  applyTheme();
}

export function watchTheme(): () => void {
  applyTheme();
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", applyTheme);
  window.addEventListener("storage", applyTheme);
  return () => {
    media.removeEventListener("change", applyTheme);
    window.removeEventListener("storage", applyTheme);
  };
}
