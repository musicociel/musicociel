import type { AuthUiMessages } from "./messages";

export type Translate = (
  key: keyof AuthUiMessages,
  params?: Record<string, string | number>,
) => string;

export function authUiErrorText(t: Translate, cause: unknown): string {
  const code = cause instanceof Error ? cause.message : "";
  if (code === "forbidden") return t("forbidden");
  if (code === "last_login_method") return t("lastLoginMethod");
  return code ? `${t("requestFailed")} (${code})` : t("requestFailed");
}

export function entityInitials(name: string): string {
  return (
    name
      .split(/\s+/u)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "?"
  );
}

export function isExpired(value?: string): boolean {
  return Boolean(value && Date.parse(value) <= Date.now());
}

interface SubjectGrantLike {
  scope: string;
  roles: string[];
  level?: "ordinary" | "admin";
}

export function sameRoles(a: readonly string[], b: readonly string[]): boolean {
  return [...a].sort().join("\0") === [...b].sort().join("\0");
}

export async function saveSubjectGrantDiff(
  authClient: {
    setGrant(input: {
      subject: string;
      scope: string;
      roles: string[];
      level?: "ordinary" | "admin";
    }): Promise<unknown>;
  },
  subject: string,
  original: readonly SubjectGrantLike[],
  edited: readonly SubjectGrantLike[],
): Promise<void> {
  const scopes = new Set([
    ...original.map((grant) => grant.scope),
    ...edited.map((grant) => grant.scope),
  ]);
  for (const scope of scopes) {
    const before = original.find((grant) => grant.scope === scope);
    const after = edited.find((grant) => grant.scope === scope);
    if (before && after && sameRoles(before.roles, after.roles)) continue;
    if (!before && !after) continue;
    await authClient.setGrant({
      subject,
      scope,
      roles: after?.roles ?? [],
      level: before?.level ?? "ordinary",
    });
  }
}
