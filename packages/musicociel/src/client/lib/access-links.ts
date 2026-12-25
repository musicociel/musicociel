import { rightsForScope } from "../../protocol/rights.js";

export interface DirectLinkGrant {
  scope: string;
  rights: readonly string[];
}

export function rightsForPreset(scope: string, preset: string): string[] {
  if (preset === "custom") return [];
  if (scope === "server") return ["edit"];
  if (scope.startsWith("library:"))
    return preset === "edit" ? ["edit"] : ["view"];
  const presets: Record<string, string[]> = {
    follow: ["view"],
    slides: ["setSlide"],
    songLeader: ["setSong", "setSlide"],
    coLeader: rightsForScope(scope).filter((right) => right !== "view"),
  };
  return presets[preset] ?? ["view"];
}

export function toggleDirectRight(
  selected: readonly string[],
  right: string,
  checked: boolean,
): string[] {
  const next = checked
    ? [...selected, right]
    : selected.filter((item) => item !== right);
  return [...new Set(next)];
}

export function invalidMaxUses(value: string, badInput: boolean): boolean {
  if (badInput) return true;
  if (value === "") return false;
  const count = Number(value);
  return !Number.isInteger(count) || count < 1;
}

export function directGrantsForRequest(
  grants: readonly DirectLinkGrant[],
): Array<{ scope: string; rights: string[] }> {
  return grants.map(({ scope, rights }) => ({
    scope,
    rights: [...new Set(rights)],
  }));
}
