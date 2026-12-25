import { impliedRights } from "../../protocol/rights.js";

export interface DirectLinkGrant {
  scope: string;
  rights: readonly string[];
}

export function diffRights(
  previous: readonly string[],
  next: readonly string[],
): { add: string[]; remove: string[] } {
  const before = new Set(previous);
  const after = new Set(next);
  return {
    add: [...after].filter((right) => !before.has(right)),
    remove: [...before].filter((right) => !after.has(right)),
  };
}

export function rightsForPreset(scope: string, preset: string): string[] {
  if (preset === "custom") return [];
  if (scope === "server") return preset === "display" ? ["display"] : ["edit"];
  if (scope.startsWith("library:"))
    return preset === "edit" ? ["edit"] : ["view"];
  const presets: Record<string, string[]> = {
    follow: ["view"],
    projector: ["view"],
    slides: ["setSlide"],
    songLeader: ["setSong", "setSlide"],
    coLeader: ["admin"],
  };
  return presets[preset] ?? ["view"];
}

export function toggleDirectRight(
  scope: string,
  selected: readonly string[],
  right: string,
  checked: boolean,
): string[] {
  if (checked) return [...new Set([...selected, right])];
  const remaining = selected.filter((item) => item !== right);
  const kept = new Set(
    remaining.flatMap((item) => [item, ...impliedRights(scope, item)]),
  );
  const lost = impliedRights(scope, right).filter(
    (implied) => implied !== right && !kept.has(implied),
  );
  const highest = lost.filter(
    (candidate) =>
      !lost.some(
        (other) =>
          other !== candidate &&
          impliedRights(scope, other).includes(candidate),
      ),
  );
  return [...new Set([...remaining, ...highest])];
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
