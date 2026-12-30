import type { AuthUiMessages } from "./messages";

export interface PasswordPolicyInput {
  minLength: number;
  requireLowercase: boolean;
  requireUppercase: boolean;
  requireDigit: boolean;
  requireSymbol: boolean;
}

export interface PasswordRequirement {
  key: keyof AuthUiMessages;
  params?: Record<string, string | number>;
}

const fallbackPolicy: PasswordPolicyInput = {
  minLength: 8,
  requireLowercase: false,
  requireUppercase: false,
  requireDigit: false,
  requireSymbol: false,
};

export function hasPasswordSymbol(value: string): boolean {
  return /[^\p{Lu}\p{Ll}\d\s]/u.test(value);
}

export function missingPasswordRequirements(
  value: string,
  policy?: PasswordPolicyInput,
): PasswordRequirement[] {
  const effective = policy ?? fallbackPolicy;
  const missing: PasswordRequirement[] = [];
  if (value.length < effective.minLength) {
    missing.push({
      key: "passwordRequirementMinLength",
      params: { count: effective.minLength },
    });
  }
  if (effective.requireLowercase && !/\p{Ll}/u.test(value)) {
    missing.push({ key: "passwordRequirementLowercase" });
  }
  if (effective.requireUppercase && !/\p{Lu}/u.test(value)) {
    missing.push({ key: "passwordRequirementUppercase" });
  }
  if (effective.requireDigit && !/\d/u.test(value)) {
    missing.push({ key: "passwordRequirementDigit" });
  }
  if (effective.requireSymbol && !hasPasswordSymbol(value)) {
    missing.push({ key: "passwordRequirementSymbol" });
  }
  return missing;
}

export function meetsPasswordPolicy(
  value: string,
  policy?: PasswordPolicyInput,
): boolean {
  return missingPasswordRequirements(value, policy).length === 0;
}
