import { getLocale } from "./paraglide/runtime.js";

export function labelValue(label: string, value: string | number): string {
  return `${label}${getLocale() === "fr" ? " : " : ": "}${value}`;
}
