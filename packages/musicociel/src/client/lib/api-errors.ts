import * as m from "./paraglide/messages.js";
import { formatBlockedRoles, type BlockedRole } from "./group-client-access.js";
import {
  deviceStructurallyAllowed,
  rolesForScope,
} from "../../protocol/rights.js";

interface ApiErrorDetails {
  blockedRoles: BlockedRole[];
  devices?: Array<{ id: string; label: string }>;
}

function isStringRecordArray(
  value: unknown,
  keys: readonly string[],
): value is Array<Record<string, string>> {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        !Array.isArray(entry) &&
        keys.every(
          (key) => typeof (entry as Record<string, unknown>)[key] === "string",
        ),
    )
  );
}

function parseErrorDetails(details: unknown): ApiErrorDetails | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const value = details as Record<string, unknown>;
  if (
    !isStringRecordArray(value.blockedRoles, ["scope", "role"]) ||
    !value.blockedRoles.every(
      (entry) =>
        rolesForScope(entry.scope).includes(entry.role) &&
        !deviceStructurallyAllowed(entry.scope, entry.role),
    )
  ) {
    return undefined;
  }
  if (
    value.devices !== undefined &&
    !isStringRecordArray(value.devices, ["id", "label"])
  ) {
    return undefined;
  }
  return {
    blockedRoles: value.blockedRoles.map(({ scope, role }) => ({
      scope,
      role,
    })),
    ...(value.devices
      ? {
          devices: value.devices.map(({ id, label }) => ({ id, label })),
        }
      : {}),
  };
}

const apiErrorMessages: Record<string, (details?: unknown) => string> = {
  account_disabled: () => m.accountDisabled(),
  account_unavailable: () => m.error(),
  body_too_large: () => m.requestTooLarge(),
  bootstrap_used: () => m.bootstrapAlreadyUsed(),
  cli_library: () => m.cliLibraryUnavailable(),
  conflict: () => m.conflict(),
  dirty: () => m.dirty(),
  empty_invite: () => m.emptyInvite(),
  empty_pass: () => m.emptyPass(),
  email_not_verified: () => m.emailNotVerified(),
  email_verification_unavailable: () => m.emailVerificationUnavailable(),
  elevation_required: () => m.elevationRequired(),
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
  group_not_allowed_for_device: (details) => {
    const parsed = parseErrorDetails(details);
    return parsed
      ? m.deviceGroupMembershipBlocked({
          roles: formatBlockedRoles(parsed.blockedRoles),
        })
      : m.groupNotAllowedForClient();
  },
  identity_already_linked: () => m.identityAlreadyLinked(),
  ignored: () => m.ignored(),
  integrity: () => m.saveArrangementError(),
  internal_error: () => m.error(),
  invalid_base_commit: () => m.invalidBaseCommit(),
  invalid_credentials: () => m.invalidCredentials(),
  invalid_email: () => m.emailUpdateFailed(),
  invalid_expiry: () => m.invalidExpiry(),
  invalid_files: () => m.invalidRequest(),
  invalid_identity: () => m.invalidIdentity(),
  invalid_invite: () => m.invalidInvite(),
  invalid_json: () => m.invalidRequest(),
  invalid_lfs_pointer: () => m.invalidRequest(),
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
  invalid_token: () => m.passwordResetInvalid(),
  invalid_username: () => m.invalidUsername(),
  invite_disabled: () => m.inviteDisabledError(),
  is_directory: () => m.pathIsDirectory(),
  last_admin: () => m.lastAdmin(),
  last_login_method: () => m.lastSignInMethodCannotUnlink(),
  local_account_required: () => m.invalidRequest(),
  local_password_not_allowed: () => m.localPasswordNotAllowed(),
  link_session_mismatch: () => m.invalidRequest(),
  mail_not_configured: () => m.mailNotConfigured(),
  missing_lfs_object: () => m.saveArrangementError(),
  not_found: () => m.notFound(),
  oidc_error: () => m.error(),
  oidc_failed: () => m.error(),
  pass_disabled: () => m.guestPassDisabled(),
  password_change_required: () => m.passwordChangeRequired(),
  pat_auth_mutation_forbidden: () => m.patAuthMutationForbidden(),
  password_unavailable: () => m.passwordUnavailable(),
  pat_forbidden: () => m.patForbidden(),
  protected: () => m.protected(),
  rate_limited: () => m.rateLimited(),
  role_not_allowed_for_device: (details) => {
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
  too_large: () => m.requestTooLarge(),
  too_many_subjects: () => m.tooManySubjects(),
  unauthorized: () => m.unauthorized(),
  unknown_provider: () => m.unknownProvider(),
  username_required: () => m.usernameRequired(),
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
