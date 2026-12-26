import * as m from "#lib/paraglide/messages.js";

export function rightLabel(role: string, _scope = ""): string {
  switch (role) {
    case "admin":
      return m.rightAdmin();
    case "createLibraries":
      return "Create libraries";
    case "createSessions":
      return m.rightCreateSessions();
    case "viewer":
      return "Viewer";
    case "editor":
      return "Editor";
    case "owner":
      return "Owner";
    case "follower":
      return "Follower";
    case "operator":
      return "Operator";
    case "host":
      return "Host";
    case "output":
      return "Display output";
    case "cast":
      return "Cast to displays";
    default:
      return role;
  }
}

export function includedIn(role: string, scope = ""): string {
  return m.includedIn({ right: rightLabel(role, scope) });
}

export function scopeLabel(scope: string, name = ""): string {
  if (scope === "server") return m.scopeServer();
  if (scope.startsWith("library:"))
    return m.scopeLibraryName({ name: name || scope.slice("library:".length) });
  if (scope.startsWith("session:"))
    return m.scopeSessionName({ name: name || scope.slice("session:".length) });
  if (scope.startsWith("display:"))
    return m.scopeDisplayName({ name: name || scope.slice("display:".length) });
  if (scope.startsWith("displayGroup:"))
    return `Display group: ${name || scope.slice("displayGroup:".length)}`;
  return scope;
}
