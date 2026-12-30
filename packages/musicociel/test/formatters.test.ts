import { afterEach, describe, expect, it } from "vitest";
import * as m from "../src/client/lib/paraglide/messages.js";
import {
  getLocale,
  overwriteGetLocale,
} from "../src/client/lib/paraglide/runtime.js";
import { formatDate, formatDateTime } from "../src/client/lib/format-date.js";

const originalLocale = getLocale();

afterEach(() => {
  overwriteGetLocale(() => originalLocale);
});

describe("locale-aware date formatting", () => {
  it("uses the selected app locale", () => {
    const value = "2024-02-29T12:00:00.000Z";
    overwriteGetLocale(() => "en");
    const english = formatDate(value);
    overwriteGetLocale(() => "fr");
    const french = formatDate(value);
    expect(english).not.toBe(french);
    expect(formatDateTime(value)).not.toBe(french);
  });

  it("returns a translated fallback for missing or invalid dates", () => {
    overwriteGetLocale(() => "fr");
    expect(formatDate(undefined)).toBe(m.dateUnavailable());
    expect(formatDateTime("not a date")).toBe(m.dateUnavailable());
  });
});
