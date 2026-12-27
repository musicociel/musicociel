import { LIBRARY_ORDERED_ROLES, SESSION_ROLES } from "../../protocol/rights.js";

export interface DirectLinkGrant {
  scope: string;
  roles: readonly string[];
}

export function impliedRoles(scope: string, role: string): string[] {
  if (scope.startsWith("library:")) {
    if (role === "git_push") return ["git_pull", "git_push"];
    if (role === "git_pull") return ["git_pull"];
    const idx = LIBRARY_ORDERED_ROLES.indexOf(
      role as (typeof LIBRARY_ORDERED_ROLES)[number],
    );
    return idx >= 0 ? [...LIBRARY_ORDERED_ROLES.slice(0, idx + 1)] : [role];
  }
  if (scope.startsWith("session:")) {
    const idx = SESSION_ROLES.indexOf(role as (typeof SESSION_ROLES)[number]);
    return idx >= 0 ? [...SESSION_ROLES.slice(0, idx + 1)] : [role];
  }
  return [role];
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

export function toggleDirectRight(
  scope: string,
  selected: readonly string[],
  role: string,
  checked: boolean,
): string[] {
  if (checked) return [...new Set([...selected, role])];
  const remaining = selected.filter((item) => item !== role);
  const kept = new Set(remaining.flatMap((item) => impliedRoles(scope, item)));
  const lost = impliedRoles(scope, role).filter(
    (implied) => implied !== role && !kept.has(implied),
  );
  const highest = lost.filter(
    (candidate) =>
      !lost.some(
        (other) =>
          other !== candidate && impliedRoles(scope, other).includes(candidate),
      ),
  );
  return [...new Set([...remaining, ...highest])];
}
