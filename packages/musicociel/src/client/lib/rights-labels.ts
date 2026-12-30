import * as m from "#lib/paraglide/messages.js";

export function rightLabel(role: string, scope = ""): string {
  switch (role) {
    case "admin":
      return m.rightAdmin();
    case "createLibraries":
      return m.rightCreateLibraries();
    case "createSessions":
      return m.rightCreateSessions();
    case "viewer":
      return m.rightViewer();
    case "editor":
      return m.rightEditor();
    case "owner":
      return m.rightOwner();
    case "git_pull":
      return m.rightGitPull();
    case "git_push":
      return m.rightGitPush();
    case "git_push_force":
      return m.rightGitPushForce();
    case "follower":
      return m.rightFollower();
    case "operator":
      return m.rightOperator();
    case "host":
      return m.rightHost();
    case "output":
      return m.rightDisplayOutput();
    case "cast":
      return m.rightCast();
    case "localPassword":
      return m.rightLocalPassword();
    case "signIn":
      return m.rightOidcSignIn({
        provider: scope.startsWith("auth:oidc:")
          ? scope.slice("auth:oidc:".length)
          : "",
      });
    default:
      return role;
  }
}

export function includedIn(role: string, scope = ""): string {
  return m.includedIn({ right: rightLabel(role, scope) });
}

export function scopeLabel(scope: string, name = ""): string {
  if (scope === "server") return m.scopeServer();
  if (scope === "auth") return m.scopeAuthentication();
  if (scope === "library:") return m.scopeAllLibraries();
  if (scope === "session:") return m.scopeAllSessions();
  if (scope === "display:") return m.scopeAllDisplays();
  if (scope === "displayGroup:") return m.scopeAllDisplayGroups();
  if (scope.startsWith("auth:oidc:"))
    return m.scopeOidcProviderName({
      name: name || scope.slice("auth:oidc:".length),
    });
  if (scope.startsWith("library:"))
    return m.scopeLibraryName({ name: name || scope.slice("library:".length) });
  if (scope.startsWith("session:"))
    return m.scopeSessionName({ name: name || scope.slice("session:".length) });
  if (scope.startsWith("display:"))
    return m.scopeDisplayName({ name: name || scope.slice("display:".length) });
  if (scope.startsWith("displayGroup:"))
    return m.scopeDisplayGroupName({
      name: name || scope.slice("displayGroup:".length),
    });
  return scope;
}
