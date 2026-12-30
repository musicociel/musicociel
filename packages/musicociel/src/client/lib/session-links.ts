import { appLink } from "../../core/app-link.js";

export interface NewSessionRequest {
  local: boolean;
  library?: string;
  setlist?: string;
  title?: string;
}

export function newSessionLink(
  base: string,
  { local, library, setlist, title }: NewSessionRequest,
): string {
  const name = title?.trim();
  return appLink(base, local ? "/session/local:new" : "/session/new", {
    ...(library && setlist ? { library, setlist } : {}),
    ...(name ? { title: name } : {}),
  });
}
