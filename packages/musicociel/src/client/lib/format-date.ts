import * as m from "./paraglide/messages.js";
import { getLocale } from "./paraglide/runtime.js";

type DateValue = string | number | Date | null | undefined;

function format(value: DateValue, options: Intl.DateTimeFormatOptions): string {
  const date =
    value instanceof Date ? value : value == null ? undefined : new Date(value);
  if (!date || !Number.isFinite(date.getTime())) return m.dateUnavailable();
  return new Intl.DateTimeFormat(getLocale(), options).format(date);
}

export function formatDateTime(value: DateValue): string {
  return format(value, { dateStyle: "short", timeStyle: "short" });
}

export function formatDate(value: DateValue): string {
  return format(value, { dateStyle: "short" });
}
