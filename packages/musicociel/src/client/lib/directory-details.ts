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
  if (details.clientKind) {
    const kind =
      details.clientKind === "display"
        ? m.defaultDisplayName()
        : details.clientKind === "tablet"
          ? m.defaultTabletName()
          : m.subjectKindDevice();
    return details.code
      ? m.displayModeCode({ mode: kind, code: details.code })
      : kind;
  }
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
  return parts.length ? parts.join(" · ") : undefined;
}
