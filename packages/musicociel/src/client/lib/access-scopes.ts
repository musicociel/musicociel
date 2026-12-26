import type { ApiConfig } from "#lib/api";
import { rolesForScope } from "../../protocol/rights.js";
import { scopeLabel } from "./rights-labels.js";

export interface ScopeOption {
  scope: string;
  label: string;
  roles: string[];
}

export async function loadScopeOptions(
  config: ApiConfig,
): Promise<ScopeOption[]> {
  const options: ScopeOption[] = [];
  if (config.isAdmin) {
    options.push({
      scope: "server",
      label: scopeLabel("server"),
      roles: [...rolesForScope("server")],
    });
  }
  for (const [name, roles] of Object.entries(config.roles.libraries)) {
    if (roles.includes("owner") || config.isAdmin) {
      options.push({
        scope: `library:${name}`,
        label: scopeLabel(`library:${name}`),
        roles: [...rolesForScope(`library:${name}`)],
      });
    }
  }
  for (const dg of config.displayGroups) {
    if (config.isAdmin) {
      options.push({
        scope: `displayGroup:${dg.id}`,
        label: scopeLabel(`displayGroup:${dg.id}`, dg.name),
        roles: [...rolesForScope(`displayGroup:${dg.id}`)],
      });
    }
  }
  return options;
}
