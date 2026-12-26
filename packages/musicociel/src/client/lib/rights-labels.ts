import * as m from "#lib/paraglide/messages.js";

export function rightLabel(right: string, scope = ""): string {
  switch (right) {
    case "view":
      return m.rightView();
    case "setSong":
      return m.rightSetSong();
    case "setSlide":
      return m.rightSetSlide();
    case "editPlan":
      return m.rightEditPlan();
    case "listParticipants":
      return m.rightListParticipants();
    case "edit":
      return scope === "server" ? m.rightEditAllLibraries() : m.rightEdit();
    case "createSessions":
      return m.rightCreateSessions();
    case "display":
      return m.rightDisplay();
    case "localSignup":
      return m.rightLocalSignup();
    case "use":
      return m.rightUseDisplay();
    case "admin":
      if (scope.startsWith("library:")) return m.rightAdminLibrary();
      if (scope.startsWith("session:")) return m.rightAdminSession();
      return m.rightAdmin();
    default:
      return right;
  }
}

export function includedIn(right: string, scope = ""): string {
  return m.includedIn({ right: rightLabel(right, scope) });
}

export function scopeLabel(scope: string, name = ""): string {
  if (scope === "server") return m.scopeServer();
  if (scope.startsWith("library:"))
    return m.scopeLibraryName({ name: name || scope.slice("library:".length) });
  if (scope.startsWith("session:"))
    return m.scopeSessionName({ name: name || scope.slice("session:".length) });
  if (scope.startsWith("display:"))
    return m.scopeDisplayName({ name: name || scope.slice("display:".length) });
  return scope;
}
