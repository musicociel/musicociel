import * as m from "./paraglide/messages.js";
import { formatBlockedRoles, type BlockedRole } from "./group-client-access.js";
import { clientAllowed, rolesForScope } from "../../protocol/rights.js";

interface ApiErrorDetails {
  blockedRoles: BlockedRole[];
  devices?: Array<{ id: string; label: string }>;
}

function parseErrorDetails(details: unknown): ApiErrorDetails | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const value = details as Record<string, unknown>;
  if (
    !Array.isArray(value.blockedRoles) ||
    !value.blockedRoles.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).scope === "string" &&
        typeof (entry as Record<string, unknown>).role === "string" &&
        rolesForScope((entry as Record<string, string>).scope).includes(
          (entry as Record<string, string>).role,
        ) &&
        !clientAllowed(
          (entry as Record<string, string>).scope,
          (entry as Record<string, string>).role,
        ),
    )
  ) {
    return undefined;
  }
  if (
    value.devices !== undefined &&
    (!Array.isArray(value.devices) ||
      !value.devices.every(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as Record<string, unknown>).id === "string" &&
          typeof (entry as Record<string, unknown>).label === "string",
      ))
  ) {
    return undefined;
  }
  return {
    blockedRoles: value.blockedRoles as BlockedRole[],
    ...(value.devices
      ? {
          devices: value.devices as Array<{ id: string; label: string }>,
        }
      : {}),
  };
}

const apiErrorMessages: Record<string, (details?: unknown) => string> = {
  account_disabled: () => m.accountDisabled(),
  body_too_large: () => m.requestTooLarge(),
  bootstrap_used: () => m.bootstrapAlreadyUsed(),
  cli_library: () => m.cliLibraryUnavailable(),
  conflict: () => m.conflict(),
  dirty: () => m.dirty(),
  empty_invite: () => m.emptyInvite(),
  empty_pass: () => m.emptyPass(),
  error: () => m.error(),
  exists: () => m.resourceExists(),
  forbidden: () => m.forbidden(),
  group_exists: () => m.groupNameTaken(),
  group_has_devices: (details) => {
    const parsed = parseErrorDetails(details);
    return parsed?.devices
      ? m.groupHasDevicesWithBlockedRoles({
          devices: parsed.devices.map((device) => device.label).join(", "),
          roles: formatBlockedRoles(parsed.blockedRoles),
        })
      : m.groupHasDevices();
  },
  group_not_allowed_for_client: (details) => {
    const parsed = parseErrorDetails(details);
    return parsed
      ? m.deviceGroupMembershipBlocked({
          roles: formatBlockedRoles(parsed.blockedRoles),
        })
      : m.groupNotAllowedForClient();
  },
  identity_already_linked: () => m.identityAlreadyLinked(),
  ignored: () => m.ignored(),
  internal_error: () => m.error(),
  invalid_base_commit: () => m.invalidBaseCommit(),
  invalid_credentials: () => m.invalidCredentials(),
  invalid_expiry: () => m.invalidExpiry(),
  invalid_identity: () => m.invalidIdentity(),
  invalid_invite: () => m.invalidInvite(),
  invalid_member: () => m.invalidMember(),
  invalid_name: () => m.invalidName(),
  invalid_pairing: () => m.invalidPairing(),
  invalid_pass: () => m.invalidGuestPass(),
  invalid_password: () => m.invalidPassword(),
  invalid_path: () => m.invalidPath(),
  invalid_request: () => m.invalidRequest(),
  invalid_role: () => m.invalidRole(),
  invalid_scopes: () => m.invalidScopes(),
  invalid_subject: () => m.invalidSubject(),
  invalid_username: () => m.invalidUsername(),
  invite_disabled: () => m.inviteDisabledError(),
  is_directory: () => m.pathIsDirectory(),
  last_admin: () => m.lastAdmin(),
  last_login_method: () => m.lastSignInMethodCannotUnlink(),
  not_found: () => m.notFound(),
  oidc_error: () => m.error(),
  pass_disabled: () => m.guestPassDisabled(),
  pat_auth_mutation_forbidden: () => m.patAuthMutationForbidden(),
  pat_forbidden: () => m.patForbidden(),
  protected: () => m.protected(),
  rate_limited: () => m.rateLimited(),
  role_not_allowed_for_client: (details) => {
    const parsed = parseErrorDetails(details);
    return parsed
      ? m.roleNotAllowedForClientDetailed({
          roles: formatBlockedRoles(parsed.blockedRoles),
        })
      : m.roleNotAllowedForClient();
  },
  role_not_allowed_for_pass: () => m.roleNotAllowedForPass(),
  session_not_found: () => m.sessionNotFound(),
  sign_in_required: () => m.signInRequired(),
  signup_disabled: () => m.signupDisabled(),
  too_many_subjects: () => m.tooManySubjects(),
  unauthorized: () => m.unauthorized(),
  unknown_provider: () => m.unknownProvider(),
  username_reserved: () => m.usernameReserved(),
  username_taken: () => m.usernameTaken(),
};

export function apiErrorMessage(
  code: unknown,
  fallback: () => string,
  details?: unknown,
): string {
  return typeof code === "string" && Object.hasOwn(apiErrorMessages, code)
    ? apiErrorMessages[code]!(details)
    : fallback();
}
