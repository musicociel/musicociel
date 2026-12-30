import { describe, expect, it } from "vitest";
import {
  meetsPasswordPolicy,
  missingPasswordRequirements,
} from "../src/browser/password-policy";

describe("password policy feedback", () => {
  it("lists every unmet requirement with the configured minimum length", () => {
    expect(
      missingPasswordRequirements("abc", {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigit: true,
        requireSymbol: true,
      }),
    ).toEqual([
      { key: "passwordRequirementMinLength", params: { count: 12 } },
      { key: "passwordRequirementUppercase" },
      { key: "passwordRequirementDigit" },
      { key: "passwordRequirementSymbol" },
    ]);
  });

  it("omits satisfied requirements and accepts a compliant password", () => {
    const policy = {
      minLength: 8,
      requireLowercase: true,
      requireUppercase: true,
      requireDigit: true,
      requireSymbol: true,
    };
    expect(missingPasswordRequirements("Abcdef1", policy)).toEqual([
      { key: "passwordRequirementMinLength", params: { count: 8 } },
      { key: "passwordRequirementSymbol" },
    ]);
    expect(missingPasswordRequirements("Abcdef1!", policy)).toEqual([]);
    expect(meetsPasswordPolicy("Abcdef1!", policy)).toBe(true);
  });

  it("uses the same eight-character fallback as the password fields", () => {
    expect(missingPasswordRequirements("short")).toEqual([
      { key: "passwordRequirementMinLength", params: { count: 8 } },
    ]);
    expect(meetsPasswordPolicy("long-enough")).toBe(true);
  });
});
