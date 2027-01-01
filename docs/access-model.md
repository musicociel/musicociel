# Access Model

Musicociel uses a unified, provider-agnostic access model built on **`@musicociel/auth`** (which has zero Musicociel-specific knowledge) configured with an application-level **`AuthPolicy`** (`packages/musicociel/src/protocol/rights.ts`). The browser-facing authentication and access-management UI is provided by **`@musicociel/auth-ui`** and served by the Node server under `/auth/*`.

Local accounts, OIDC providers, temporary Guest Passes, and paired devices are all active simultaneously — there are no mutually exclusive auth modes.

Set `trustProxy: true` in `config.yml`, pass `--trust-proxy`, or set
`MUSICOCIEL_TRUST_PROXY=1` when the server is behind a trusted reverse proxy.
This defaults to false. Without it, requests forwarded by the proxy share the
proxy's per-address authentication throttle. When enabled, throttling uses the
last address in `X-Forwarded-For`, and the external scheme uses
`X-Forwarded-Proto`; only enable it when the proxy controls those headers and
untrusted clients cannot connect to the application port directly. Direct
requests without those headers use the socket address and protocol.

---

## Secret files

Secrets are read from files at startup. `config.yml` holds only their paths,
relative to the data directory or absolute:

```yaml
cookieSecretFile: /run/secrets/musicociel-cookie
smtp:
  passwordFile: /run/secrets/musicociel-smtp
auth:
  oidc:
    - id: authelia
      issuer: https://auth.example.org
      clientId: musicociel
      clientSecretFile: /run/secrets/musicociel-oidc
```

- Each file contains exactly the secret: spaces and newlines count, including a
  newline at the end. Write it with `printf %s` or pipe it through `tr -d '
'`,
  as `echo` and most editors add one. Make it readable only by the server's user.
- A missing or empty file stops the server at startup.
- `cookieSecretFile` holds at least 64 hex characters (`openssl rand -hex 32 | tr -d '
'`).
  Without it, the server creates `auth/cookie-secret` in its data directory.
- The server needs the actual value of these three secrets, so a hash can't
  replace them.
- Files are the only source: a secret in an environment variable is ignored,
  and a secret written directly in `config.yml` is rejected by schema validation.

---

## Email verification and password recovery

Configure `publicUrl` and SMTP to enable verification and password-reset mail.
The SMTP password is read from the file set in `passwordFile` (see
[Secret files](#secret-files)).

```yaml
publicUrl: https://music.example.org
smtp:
  host: smtp.example.org
  port: 587
  secure: false
  requireTls: true
  user: musicociel
  passwordFile: /run/secrets/musicociel-smtp
  from: Musicociel <no-reply@example.org>
```

`requireTls` defaults to true when `secure` is false. Disable
STARTTLS only for a trusted local plaintext relay. If SMTP or `publicUrl` is
missing, mail actions stay disabled. Use `musicociel users reset-link
<username>` to generate a 24-hour set-password link for an account without a
password. See [`config.example.yml`](./config.example.yml) for a complete example.

---

## 1. Actors and composite principals

| Actor      | Subject format                            | Lifetime                    | Admin?    | Groups?                            | Use case                                                                                                                                                                          |
| ---------- | ----------------------------------------- | --------------------------- | --------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **User**   | `user:<id>`                               | Permanent                   | Yes       | Yes                                | People signing in with a local password (`scrypt`) and/or linked OIDC identities. Can mint constrained PATs.                                                                      |
| **Device** | `device:<id>`                             | Long-lived once paired      | **Never** | Yes, except authentication methods | Shared devices such as displays and band tablets. Devices can be inventoried before pairing; pairing and reconnect links rotate credentials while preserving identity and access. |
| **Pass**   | Ephemeral cookie containing pass-link IDs | Temporary and always finite | **Never** | **Never**                          | Guests using temporary QR/share links. Pausing, expiring, or deleting the pass link revokes every use in O(1).                                                                    |

Additional wildcard grant subjects are:

- `anonymous` — public access, including unauthenticated visitors;
- `user` — any active signed-in user;
- `device` — any active paired device.

`pass` is also a channel-wide access-lock selector, but it is not a persistent grant subject: pass rights live on individual temporary-pass links.

A browser request can represent a **composite principal**: user session + paired-device credential + temporary passes + the public baseline. Effective rights are additive across those independent channels. Signing out removes the user session and local temporary passes, but never removes the paired-device credential. “Forget temporary access” clears local passes; “Forget this device” removes that device identity and credential. Administrators can instead disconnect only the current credential (keeping the device and its access) or delete the device entirely.

All authentication cookies (`musicociel_session`, `musicociel_device`, `musicociel_pass`, `musicociel_oidc_state`) are **`HttpOnly`**, **`SameSite=Lax`**, and **HMAC-SHA256 signed**; forged values are rejected before lookup. Ordinary first browser visits never create a device or cookie.

`localhost` receives **no implicit privileges**.

### Elevated authentication

Access-changing operations require more than merely having an active session. The server maintains a 10-minute elevated-authentication window inside the signed user-session payload; client-side state is never trusted. A fresh local-password or OIDC sign-in starts elevated. After the window expires, sensitive mutations from a signed-in user return `elevation_required`, and the auth UI asks for the current password or fresh OIDC re-authentication before retrying the original request. Signed-out users still receive the ordinary sign-in/permission failure first.

This applies to account credential/profile changes, OIDC identity linking (checked both when the link flow starts and again when the provider callback completes, so a flow whose elevation expires before its callback links nothing), PAT creation and revocation, grant and access-lock changes, invite and temporary-access administration, group membership, device pairing/reconnection/disconnection/deletion, user administration, server security settings, and destructive library or Display Group administration. Read-only pages, ordinary content editing, casting, and non-security preferences do not require elevation. A paired device may still rename or forget only itself because possession of that device credential is already proof for that self-service action.

Local sign-in usernames can be changed independently from passwords. Changing a username or display name does not invalidate sessions because sessions are bound to immutable user IDs. User pickers display a stable secondary identifier (local username, otherwise an OIDC identity summary, otherwise a short stable user-ID suffix) rather than relying on display names as identity.

E-mail addresses are optional. When an address is changed, the new address becomes active only after its verification link is used; the old address is notified when present. Password-reset e-mails are sent only to the verified current address. Reset/setup links remain account-recovery proof, but they are not a routine step-up mechanism for access administration.

Password policy is enforced whenever a password is created or changed. Because stored hashes cannot reveal character classes, an existing password is checked in clear text at the next local sign-in. If it no longer satisfies the current policy, no session is issued: the user receives a one-time 15-minute password-change challenge and must choose a compliant password before continuing. Server administrators can also delete a user's password; this invalidates that user's sessions, disables password sign-in until a compliant password is set again, and keeps the local username so an administrator-issued reset/setup link can restore access.

---

## 2. Musicociel role policy

- **`server`** (flat capabilities):
  - `admin` — full server administration (users, groups, invites, devices, Display Groups, settings). Display output is not an access right: a paired device shows sessions only while it belongs to a Display Group.
  - `createLibraries` — create managed libraries (auto-grants `owner` on the created library).
  - `createSessions` — create live sessions (auto-grants `host` on the created session).
- **`auth`**:
  - `localPassword` — use, set, change, and reset a local password. An effective `anonymous` grant also enables public username/password account creation.
- **`auth:oidc:<provider>`**:
  - `signIn` — use that configured OIDC provider for sign-in, invite-based signup, and account linking. An effective `anonymous` grant also enables public first-login self-provisioning. The wildcard `user` subject never applies before an account exists; invites remain additive when public signup is disabled.
- **`library:<id>`** (ordered tiers: `viewer < editor < owner`):
  - `viewer` — browse and view songs and setlists.
  - `editor` — edit songs and setlists (implies `viewer`).
  - `owner` — manage library access, guest links, and library lifecycle (implies `editor`). Public (`anonymous`) and Git grants are ordinary grants whose effectiveness is controlled by access locks; administrators can use admin-level grants or remove the relevant locks.
  - `git_pull` / `git_push` / `git_push_force` — flat Git capabilities; `git_push` implies `git_pull`, and `git_push_force` implies `git_push`. Only `git_push_force` permits non-fast-forward updates.
- **`session:<room>`** (ordered tiers: `follower < operator < host`):
  - `follower` — follow the live song and slide.
  - `operator` — advance slides and switch songs (implies `follower`; cannot edit the setlist, cast, manage access, or end the session).
  - `host` — full session control: manage access and guest links, edit the setlist, cast to Display Groups, end the session (implies `operator`).
- **`displayGroup:<id>`**:
  - `cast` — cast sessions to all displays in the group and blank/uncast them (implied by `server:admin`).

Managed libraries use generated stable lowercase UUIDv4 identifiers in scopes, routes, repository URLs, synchronization metadata, and stored references; their display names can change without moving folders or invalidating grants and content references. Libraries configured with `--lib` use their configured CLI name as their immutable identifier.

Scope families use the trailing-colon form (`library:`, `session:`, and `displayGroup:`). A grant stored on a family applies to every concrete scope in that family: for example, `library:` + `viewer` applies to `library:01234567-89ab-4cde-8abc-0123456789ab`. Family grants are managed on their own “All …” access pages. Concrete scope pages show applicable family grants as inherited read-only rows; editing them requires permission to manage the family scope itself (or server administration). Deleting or replacing one concrete resource does not delete family-wide grants.

### Credential-type limits and policy predicates

Passes and devices can never hold server administration or authentication-method rights; those are structural credential-type limits. Other pass/device restrictions are not hard-coded policy: they are seeded as access locks on first start and can be changed deliberately by server administrators.

**`patAllowed`** remains application-defined policy: the scopes and roles Musicociel intentionally exposes to Personal Access Tokens. These are data/API capabilities such as library and Git access, not auth administration.

---

## 3. Grant levels and access locks

Every persistent grant is either:

- **admin-level** — always evaluated and editable only by server administrators;
- **ordinary** — normally editable by authorized scope managers, but ignored when blocked by a matching access lock.

Invites, guest passes, and device pairings also carry a level. They default to `ordinary`; only server administrators can create `admin` templates, and rights produced by those templates inherit that level.

An access lock is a wildcard-capable filter:

```ts
interface AccessLock {
  scope?: string; // exact scope, family such as "library:", or omitted for any scope
  role?: string; // omitted for any role
  subject?: string; // omitted for any principal
}
```

For matching principals and permissions, ordinary rights are ignored and only admin-level rights are evaluated. Locks never grant access by themselves and never delete existing ordinary grants; removing a lock reactivates them. A completely empty lock is global lockdown.

Lock subjects are principal selectors:

- `anonymous` matches the public access channel;
- `user` / `user:<id>` match any or one user identity channel;
- `device` / `device:<id>` match any or one paired-device identity channel;
- `pass` matches any temporary-pass channel (there is no `pass:<id>` selector because individual pass links already have editable rights, pause, expiry, and deletion);
- `group:<id>` matches identity channels whose user or device belongs to that group;
- omitting the subject matches every principal.

Consequently, a user-specific lock cannot be bypassed through group membership or the wildcard `user` subject. The same ordinary group grant can be inactive for a locked member while remaining active for other members. Independent bearer passes and paired-device channels are not treated as that user's own channel; controlling them requires a device/pass-appropriate broader lock.

Role implications are considered when matching locks. For example, locking `editor` also prevents ordinary `owner` grants from bypassing it, because `owner` implies `editor`.

### First-start access blueprint

On a completely empty auth store, Musicociel seeds deterministic ordinary grants and access locks. There is no migration for existing stores.

Initial ordinary grants are:

- `user` → scope `auth`, role `localPassword`;
- `user` → scope family `auth:oidc:`, role `signIn`, covering current and future OIDC providers.

Initial locks are granular rather than one global anonymous lock:

- anonymous public access is locked for server, authentication methods, library viewing/editing/Git, session following, and Display Groups;
- ordinary library Git pull/push/force-push rights are locked for every subject;
- pass rights are locked for server/authentication use, library editing and Git, session hosting, and Display Groups, preserving the safe default of library viewing and session follower/operator access;
- device rights are locked for server administration/creation, authentication methods, library ownership, and library Git, while ordinary device viewing/editing, session, and casting rights remain available.

Because these are data rather than hard-coded predicates, administrators can remove only one narrow lock (for example anonymous library viewing) or deliberately create an admin-level grant. Role implications still apply: enabling Git push also requires enabling Git pull, enabling force-push also requires enabling push, and locking a lower capability also constrains ordinary higher capabilities that imply it.

---

## 4. Display Groups and booth operator rule

Any paired device may belong to one **Display Group** (for example _Sanctuary_: Front Projector + Confidence Monitor + OBS). Membership alone makes that device a display output; there is no separate grantable display-output right.

- Casting a session to a Display Group requires `session:<room>:host` and `displayGroup:<id>:cast`, and switches every screen in the group to that session while each display keeps its own independent layout/view options.
- **Booth operator rule:** any actor holding `displayGroup:<id>:cast` automatically receives temporary **`operator`** (never `host`) on whichever session is currently cast to that Display Group, plus the ability to blank/uncast the group. The moment the session is uncast, that operator control ends immediately.

Display Groups are managed in the application at `/#/display-groups`; their access is managed through the canonical `/auth/access/displayGroup%3A<id>` page.

---

## 5. Onboarding flows

Canonical join links are server URLs, not application hash routes:

1. **Bootstrap invite (`/auth/join?i=<secret>`):** generated when zero admin users exist. It carries only `server:admin`; signup eligibility is evaluated from the rights the account will effectively hold after redemption, including wildcard/family grants and server-admin implication. Creates the first admin account through local signup or an allowed OIDC provider.
2. **User invite (`/auth/join?i=<secret>`):** created by server administrators. It can grant scopes and group memberships, and offers local signup only when the rights it confers include scope `auth`, role `localPassword`; provider signup/linking is controlled by scope `auth:oidc:<provider>`, role `signIn`. New invites default to one use and a seven-day expiration; administrators can explicitly change use limits, expiration, rights, groups, and disabled state for future redemptions.
3. **Guest pass (`/auth/join?p=<secret>`):** a finite temporary bearer link. Its label, expiration, rights, and paused state can be edited centrally; changes apply immediately to every browser using the link. It can be deleted centrally and forgotten locally. Ordinary rights are subject to matching access locks.
4. **Device pairing / reconnect (`/auth/join?c=<secret>`):** a one-use, short-lived link created by administrators. It either pairs a new device or rotates the credential of an existing device while preserving its identity and grants. Administrators may create an unpaired device first, assign its label, rights, and groups, and generate a pairing link later. Pending or stale pairing links can be deleted from the device details page; deletion invalidates the secret immediately without affecting an already paired device.

---

## 6. Personal Access Tokens

Users can mint PATs from `/auth/account` only when they effectively hold at least one `patAllowed` scope/role. If no PAT-eligible right is available, the PAT section is hidden.

A PAT can be unrestricted within the user's PAT-eligible effective rights or narrowed to selected scopes/roles. The account page shows each token's stored permissions and can prefill the creation form with the same permission set when a replacement token is needed. Server administrators can inspect every active PAT, including its owner and permissions, from `/auth/tokens` and revoke any of them; ordinary users can list and revoke only their own tokens. PATs are strictly data/API credentials: they can never mutate auth state, accounts, groups, invites, pass links, devices, locks, or Display Group assignments, and every authorization check additionally requires `patAllowed(scope, role)`.

Generated bearer secrets (PATs, password/e-mail tokens, invite and temporary-access secrets, pairing secrets, device credentials, and OIDC transaction secrets) use 48 random bytes.

---

## 7. Security invariants

1. Passes are always temporary, never admin, never in groups, and O(1)-revoked when their pass link is paused, expired, or deleted.
2. Devices are never `server:admin`, and neither devices nor passes can hold authentication-method rights.
3. PATs can never mutate auth, accounts, groups, invites, pass links, devices, locks, or Display Group assignments.
4. The last active `server:admin` user cannot be removed, disabled, or demoted.
5. `displayGroup:<id>:cast` grants temporary `operator` (never `host`) only while a session is cast to that Display Group.
6. Local-password and provider-specific OIDC authentication are rights-controlled; revoking a right makes that authentication method unusable without erasing the stored password hash or identity link.
7. Public, Git, pass, and device restrictions that are not structural credential limits are represented as access locks, not hidden assignment predicates.

---

## 8. Access management UI

Canonical server-served pages are:

- `/auth/login` — sign-in, email verification, password reset;
- `/auth/join` — invite, temporary-access, and device-pairing redemption;
- `/auth/account` — profile, authentication methods, linked identities, PATs, temporary passes, and self-service device rename/forget;
- `/auth/access` — searchable list of manageable concrete scopes and “All …” scope-family entries;
- `/auth/access-locks` — administrator access-lock management;
- `/auth/users` — user search, creation, password-policy settings, and user detail management;
- `/auth/tokens` — administrator inventory of active PATs with owners, permissions, usage, expiration, and revocation;
- `/auth/groups` — group search, creation, membership, and group detail management;
- `/auth/devices` — device inventory, pairing/reconnect, credential disconnect, rights, groups, and deletion;
- `/auth/invites` — invite creation and editable usage, expiration, rights, groups, and status;
- `/auth/temporary-access` — temporary bearer-link creation and editable expiration, rights, and status;
- `/auth/access/<encoded-scope>` — direct access management for one scope.

There are no compatibility application routes for `/login` or `/join`.

Entity lists use server-side filtering and pagination, and entity rows open dedicated detail pages. Permission forms select named users, groups, devices, and wildcard subjects through autocomplete rather than raw subject IDs. Non-admin scope managers can discover minimal directory entries needed for assignment, but subjects whose roles are all locked are not offered for ordinary assignments.

The scoped access UI presents ordered roles as simple access levels and displays all flat capabilities directly. Inactive and partially inactive ordinary grants caused by locks are visually distinguished. Admin-level grants are read-only for non-admin scope managers. Password creation and change forms require confirmation, show password strength, and enforce the server-configured minimum length and character-class policy.
