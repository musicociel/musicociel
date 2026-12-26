import type { ApiConfig } from "#lib/api";
import { rightsForScope } from "../../protocol/rights.js";
import { scopeLabel } from "./rights-labels.js";

export interface ScopeOption {
  scope: string;
  label: string;
  rights: string[];
}

export async function loadScopeOptions(
  config: ApiConfig,
): Promise<ScopeOption[]> {
  const options: ScopeOption[] = [];
  if (config.rights.server.includes("admin"))
    options.push({
      scope: "server",
      label: scopeLabel("server"),
      rights: [...rightsForScope("server")],
    });
  for (const [name, rights] of Object.entries(config.rights.libraries))
    if (rights.includes("admin"))
      options.push({
        scope: `library:${name}`,
        label: scopeLabel(`library:${name}`),
        rights,
      });
  const sessionsResponse = await fetch("/api/sessions", {
    cache: "no-store",
  });
  if (sessionsResponse.ok) {
    const sessions = (await sessionsResponse.json()) as Array<{
      id: string;
      title: string;
      rights: string[];
    }>;
    for (const session of sessions)
      if (session.rights.includes("admin"))
        options.push({
          scope: `session:${session.id}`,
          label: scopeLabel(`session:${session.id}`, session.title),
          rights: session.rights,
        });
  }
  const displaysResponse = await fetch("/api/displays", {
    cache: "no-store",
  });
  if (displaysResponse.ok) {
    const displays = (await displaysResponse.json()) as Array<{
      id: string;
      name: string;
    }>;
    for (const display of displays)
      options.push({
        scope: `display:${display.id}`,
        label: scopeLabel(`display:${display.id}`, display.name),
        rights: ["use"],
      });
  }
  return options;
}
