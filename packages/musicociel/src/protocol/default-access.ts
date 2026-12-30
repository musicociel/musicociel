import {
  AUTH_LOCAL_PASSWORD_ROLE,
  AUTH_METHOD_SCOPE,
  AUTH_OIDC_SCOPE_PREFIX,
  AUTH_OIDC_SIGN_IN_ROLE,
} from "@musicociel/auth";

export type DefaultAccessGrantLevel = "ordinary" | "admin";

export interface DefaultAccessGrant {
  subject: string;
  scope: string;
  roles: string[];
  level?: DefaultAccessGrantLevel;
}

export interface DefaultAccessLock {
  scope?: string;
  role?: string;
  subject?: string;
}

export function defaultInitialGrants(): DefaultAccessGrant[] {
  return [
    {
      subject: "user",
      scope: AUTH_METHOD_SCOPE,
      roles: [AUTH_LOCAL_PASSWORD_ROLE],
    },
    {
      subject: "user",
      scope: AUTH_OIDC_SCOPE_PREFIX,
      roles: [AUTH_OIDC_SIGN_IN_ROLE],
    },
  ];
}

export function defaultInitialAccessLocks(): DefaultAccessLock[] {
  const locks: DefaultAccessLock[] = [];
  const add = (subject: string | undefined, scope: string, role?: string) => {
    locks.push({
      ...(subject ? { subject } : {}),
      scope,
      ...(role ? { role } : {}),
    });
  };

  add("anonymous", "server");
  add("anonymous", AUTH_METHOD_SCOPE);
  add("anonymous", AUTH_OIDC_SCOPE_PREFIX);
  add("anonymous", "library:", "viewer");
  add("anonymous", "library:", "editor");
  add("anonymous", "library:", "git_pull");
  add("anonymous", "library:", "git_push");
  add("anonymous", "library:", "git_push_force");
  add("anonymous", "session:", "follower");
  add("anonymous", "display:");
  add("anonymous", "displayGroup:");

  add(undefined, "library:", "git_pull");
  add(undefined, "library:", "git_push");
  add(undefined, "library:", "git_push_force");

  add("pass", "server");
  add("pass", AUTH_METHOD_SCOPE);
  add("pass", AUTH_OIDC_SCOPE_PREFIX);
  add("pass", "library:", "editor");
  add("pass", "library:", "git_pull");
  add("pass", "library:", "git_push");
  add("pass", "library:", "git_push_force");
  add("pass", "session:", "host");
  add("pass", "display:");
  add("pass", "displayGroup:");

  add("device", "server", "admin");
  add("device", "server", "createLibraries");
  add("device", AUTH_METHOD_SCOPE);
  add("device", AUTH_OIDC_SCOPE_PREFIX);
  add("device", "library:", "owner");
  add("device", "library:", "git_pull");
  add("device", "library:", "git_push");
  add("device", "library:", "git_push_force");

  return locks;
}
