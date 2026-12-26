import type { ApiConfig, LibraryHead } from "#lib/api";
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
  const libraries = new Set(Object.keys(config.roles.libraries));
  if (config.isAdmin) {
    const response = await fetch("/api/libraries", { cache: "no-store" });
    if (response.ok) {
      const data = (await response.json()) as
        | LibraryHead[]
        | {
            libraries?: LibraryHead[];
          };
      const rows = Array.isArray(data) ? data : (data.libraries ?? []);
      for (const library of rows) libraries.add(library.name);
    }
  }
  for (const name of libraries) {
    const roles = config.roles.libraries[name] ?? [];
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
