import type { DirectoryEntry } from "@musicociel/auth";
import * as m from "./paraglide/messages.js";

export function formatDirectoryDetails(
  details: DirectoryEntry["details"],
): string | undefined {
  if (!details) return undefined;
  if (details.memberCount !== undefined) {
    return details.memberCount === 1
      ? m.directoryOneMember()
      : m.directoryMemberCount({ count: details.memberCount });
  }
  if (details.code) return m.directoryDeviceCode({ code: details.code });
  const parts = [];
  if (details.localUsername) {
    parts.push(m.directoryLocalUsername({ username: details.localUsername }));
  }
  if (details.providers?.length) {
    parts.push(
      m.directoryIdentityProviders({
        providers: details.providers.join(", "),
      }),
    );
  }
  if (parts.length) return parts.join(" · ");
  return details.stableId;
}
