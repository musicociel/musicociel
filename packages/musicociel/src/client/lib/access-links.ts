export function canRemoveAccessGrantedByLink(
  scope: string,
  rights: readonly string[],
): boolean {
  return scope === "server"
    ? rights.includes("admin")
    : scope.startsWith("session:") && rights.includes("manageRights");
}
