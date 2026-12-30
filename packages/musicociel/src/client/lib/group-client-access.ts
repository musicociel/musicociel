import type { PassGrant } from "@musicociel/auth";
import { deviceStructurallyAllowed } from "../../protocol/rights.js";
import * as m from "./paraglide/messages.js";
import { rightLabel, scopeLabel } from "./rights-labels.js";

export interface BlockedRole {
  scope: string;
  role: string;
}

export interface GroupAccessInfo {
  id: string;
  grants: PassGrant[];
  members: string[];
}

function isClientRoleDisallowed(scope: string, role: string): boolean {
  return !deviceStructurallyAllowed(scope, role);
}

export function blockedClientRoles(
  grants: readonly Pick<PassGrant, "scope" | "roles">[],
): BlockedRole[] {
  const blocked = new Map<string, BlockedRole>();
  for (const grant of grants) {
    for (const role of grant.roles) {
      if (isClientRoleDisallowed(grant.scope, role)) {
        blocked.set(`${grant.scope}\u0000${role}`, {
          scope: grant.scope,
          role,
        });
      }
    }
  }
  return [...blocked.values()];
}

export function clientDisallowedRoles(
  scope: string,
  roles: readonly string[],
): string[] {
  return roles.filter((role) => isClientRoleDisallowed(scope, role));
}

export function formatBlockedRoles(roles: readonly BlockedRole[]): string {
  return roles
    .map(
      ({ scope, role }) =>
        `${rightLabel(role, scope)} (${scopeLabel(
          scope,
          scope.includes(":") ? scope.slice(scope.indexOf(":") + 1) : "",
        )})`,
    )
    .join(", ");
}

export function groupMembershipRestriction(
  roles: readonly BlockedRole[],
  short = false,
): string {
  const formattedRoles = formatBlockedRoles(roles);
  return short
    ? m.deviceGroupMembershipShort({ roles: formattedRoles })
    : m.deviceGroupMembershipBlocked({ roles: formattedRoles });
}

export function groupDeviceRoleRestriction(
  deviceLabels: readonly string[],
): string {
  return m.groupDevicesBlockRights({ devices: deviceLabels.join(", ") });
}

export function rolesNotAppliedToDevices(
  roles: readonly BlockedRole[],
): string {
  return m.rightsNotAppliedToDevices({ roles: formatBlockedRoles(roles) });
}

export async function loadGroupAccessInfo(): Promise<GroupAccessInfo[]> {
  const groups: GroupAccessInfo[] = [];
  const limit = 200;
  let offset = 0;
  let total = 0;
  do {
    const response = await fetch(
      `/api/auth/groups?limit=${limit}&offset=${offset}`,
      { cache: "no-store" },
    );
    if (!response.ok) throw new Error("group_list_failed");
    const page = (await response.json()) as {
      items?: Array<{ id: string; grants?: PassGrant[]; members?: string[] }>;
      total?: number;
    };
    const items = page.items ?? [];
    groups.push(
      ...items.map((group) => ({
        id: group.id,
        grants: group.grants ?? [],
        members: group.members ?? [],
      })),
    );
    total = page.total ?? items.length;
    offset += items.length;
    if (items.length === 0) break;
  } while (offset < total);
  return groups;
}
