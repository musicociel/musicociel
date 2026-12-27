import { afterEach, describe, expect, it } from "vitest";
import * as m from "../src/client/lib/paraglide/messages.js";
import {
  getLocale,
  overwriteGetLocale,
} from "../src/client/lib/paraglide/runtime.js";
import { formatDirectoryDetails } from "../src/client/lib/directory-details.js";
import { formatDate, formatDateTime } from "../src/client/lib/format-date.js";

const originalLocale = getLocale();

afterEach(() => {
  overwriteGetLocale(() => originalLocale);
});

describe("directory detail formatter", () => {
  it("formats member counts with singular and plural translations", () => {
    overwriteGetLocale(() => "en");
    expect(formatDirectoryDetails({ memberCount: 1 })).toBe("1 member");
    expect(formatDirectoryDetails({ memberCount: 2 })).toBe("2 members");
    overwriteGetLocale(() => "fr");
    expect(formatDirectoryDetails({ memberCount: 1 })).toBe("1 membre");
    expect(formatDirectoryDetails({ memberCount: 2 })).toBe("2 membres");
  });

  it("localizes a device pairing code", () => {
    overwriteGetLocale(() => "en");
    expect(formatDirectoryDetails({ code: "ABCD" })).toBe("Code ABCD");
    overwriteGetLocale(() => "fr");
    expect(formatDirectoryDetails({ code: "ABCD" })).toBe("Code ABCD");
  });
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
