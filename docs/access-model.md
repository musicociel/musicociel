# Access Model

Musicociel uses a unified, provider-agnostic access model built on **`@musicociel/auth`** (which has zero Musicociel-specific knowledge) configured with an application-level **`AuthPolicy`** (`packages/musicociel/src/protocol/rights.ts`).

Local accounts, OIDC providers (e.g. Authelia), temporary Guest Passes, paired Displays, and paired Band Tablets are all active simultaneously — there are no mutually exclusive auth modes.

Set `trustProxy: true` in `config.yml`, pass `--trust-proxy`, or set
`MUSICOCIEL_TRUST_PROXY=1` when the server is behind a trusted reverse proxy.
This defaults to false. Without it, requests forwarded by the proxy share the
proxy's per-address authentication throttle. When enabled, throttling uses the
last address in `X-Forwarded-For`; only enable it when the proxy controls that
header. Direct requests without that header use the socket address.

---

## Email verification and password recovery

Configure `publicUrl` and SMTP to enable verification and password-reset mail.
SMTP passwords are read only from `MUSICOCIEL_SMTP_PASSWORD`; do not put a
password in `config.yml`.

```yaml
publicUrl: https://music.example.org
smtp:
  host: smtp.example.org
  port: 587
  secure: false
  requireTls: true
  user: musicociel
  from: Musicociel <no-reply@example.org>
```

The SMTP settings can also be supplied with `MUSICOCIEL_SMTP_HOST`,
`MUSICOCIEL_SMTP_PORT`, `MUSICOCIEL_SMTP_SECURE`, `MUSICOCIEL_SMTP_USER`, and
`MUSICOCIEL_SMTP_FROM`. `requireTls` (or `require_tls`) defaults to true when
`secure` is false; `MUSICOCIEL_SMTP_REQUIRE_TLS=1|0` overrides it. Disable
STARTTLS only for a trusted local plaintext relay. If SMTP or `publicUrl` is
missing, mail actions stay disabled. Use `musicociel users reset-link
<username>` to generate a 24-hour set-password link for an account without a
password. See
[`config.example.yml`](./config.example.yml) for a complete example.

## 1. Three Generic Actors

| Actor      | Subject format              | Lifetime                         | Admin?    | Groups?         | Use case                                                                                                                                                                                            |
| ---------- | --------------------------- | -------------------------------- | --------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **User**   | `user:<id>`                 | Permanent                        | Yes       | Yes             | People signing in with local password (`scrypt`) and/or linked OIDC identities (`oidc:<provider>:<sub>`). Can mint data-only PATs.                                                                  |
| **Client** | `client:<id>`               | Long-lived (admin-paired)        | **Never** | Yes (non-admin) | Trusted hardware with an admin label and verification code (`A3F9-2C`): Displays (Projector, Confidence Monitor, OBS) and shared Band Tablets. Supports 1-use pairing and Reconnect token rotation. |
| **Pass**   | Ephemeral cookie (`passId`) | Temporary (`24h` / `7d` / `30d`) | **Never** | **Never**       | Guests scanning a temporary QR code for a Library or Live Session. Pausing, expiring, or deleting the Pass Link revokes every Pass issued by it in **O(1)**.                                        |

All authentication cookies (`musicociel_session`, `musicociel_client`, `musicociel_pass`, `musicociel_oidc_state`) are **`HttpOnly`**, **`SameSite=Lax`**, and **HMAC-SHA256 signed**; forged values are rejected immediately before any lookup. Ordinary first browser visits never create a Client or cookie.

`localhost` receives **no implicit privileges**.

---

## 2. Musicociel Role Policy

- **`server`** (flat capabilities):
  - `admin` — full server administration (users, groups, invites, clients, Display Groups, settings). Does **not** automatically make a browser a Display (`display:<id>:output`).
  - `createLibraries` — create managed libraries (auto-grants `owner` on the created library).
  - `createSessions` — create live sessions (auto-grants `host` on the created session).
- **`library:<name>`** (ordered tiers: `viewer < editor < owner`):
  - `viewer` — browse and view songs & setlists.
  - `editor` — edit songs & setlists (implies `viewer`).
  - `owner` — manage library access, Guest QRs, and library lifecycle (implies `editor`). Making a library public (`anonymous:viewer`) requires `server:admin`, or `owner` when `allowPublicLibraries` is enabled by an admin.
- **`session:<room>`** (ordered tiers: `follower < operator < host`):
  - `follower` — follow the live song & slide.
  - `operator` — advance slides & switch songs (implies `follower`; cannot edit setlist, cast, manage access, or end the session).
  - `host` — full session control: manage access & Guest QRs, edit the setlist, cast to Display Groups, end the session (implies `operator`).
- **`display:<id>`**:
  - `output` — marks a paired `client:<id>` as a named Display screen (not implied by `server:admin`).
- **`displayGroup:<id>`**:
  - `cast` — cast sessions to all displays in the group and blank/uncast them (implied by `server:admin`).

### Policy Predicates

- **`passAllowed`**: only `library:<name>:viewer`, `session:<room>:follower`, and `session:<room>:operator`.
- **`clientAllowed`**: never `server:admin`, never `server:createLibraries`, never `library:<name>:owner`.

---

## 3. Display Groups & Booth Operator Rule

Every paired Display (`client:<id>` with `display:<id>:output`) belongs to a **Display Group** (e.g. _Sanctuary_: Front Projector + Confidence Monitor + OBS).

- Casting a session to a Display Group requires `session:<room>:host` and `displayGroup:<id>:cast`, and switches every screen in the group to that session while each display keeps its own independent layout/view options.
- **Booth operator rule:** Any actor holding `displayGroup:<id>:cast` automatically receives temporary **`operator`** (never `host`) on whichever session is currently cast to that Display Group, plus the ability to blank/uncast the group. The moment the session is uncast, that operator control ends immediately.

---

## 4. Four Onboarding Flows

1. **Bootstrap invite (`/join#i=<secret>`):** auto-generated when zero admin Users exist (1-use, 15 minutes). Creates the first admin account (1-step local signup or OIDC sign-in).
2. **User invite (`/join#i=<secret>`):** admin-only, optional local signup, attaches the signed-in `User` to selected Groups/Roles.
3. **Pass Link (`/join#p=<secret>`):** temporary Guest QR created inline on a Library or Live Session (`24h` / `7d` / `30d`), constrained by `passAllowed`, revocable in O(1).
4. **Client pairing / Reconnect (`/join#c=<secret>`):** admin-only, 1-use, 10 minutes. Pairs a new Display or Band Tablet (`client:<id>`) or rotates an existing Client's token via Reconnect.

---

## 5. Personal Access Tokens (PATs)

Users can mint Personal Access Tokens on their Personal Account page (`/login?manage=1`) for Git HTTP (`push`/`pull`) and library data APIs. PATs are strictly **data-only** and can never mutate auth state, accounts, groups, invites, Pass Links, Clients, or Display Group assignments.

---

## 6. Six Security Invariants

1. Passes are always temporary, never admin, never in Groups, and O(1)-revoked when their Pass Link is paused, expired, or deleted.
2. Clients are never `server:admin` and are constrained by `clientAllowed`.
3. Only `server:admin` (or a library `owner` when `allowPublicLibraries` is enabled) can grant `anonymous` access.
4. PATs can never mutate auth, accounts, groups, invites, Pass Links, Clients, or Display Group assignments.
5. The last active `server:admin` `User` cannot be removed, disabled, or demoted.
6. `displayGroup:<id>:cast` grants temporary `operator` (never `host`) only while a session is cast to that Display Group.

## 7. Access management UI

The server-admin Access page has four sections: Users, Groups, Invites, and Devices. The user, group, invite, and client lists share server-side filtering and pagination, with one client-side paged-list implementation. Permission forms select named subjects from the directory rather than asking people to enter subject IDs.

The directory resolves users, groups, clients, and `anonymous`. Non-admin permission managers see names and subject kinds only; server admins may also see account and device details. Disabled users are omitted from search results but remain resolvable in existing grants.

Device pairing distinguishes a Display, which can show output but cannot control a session, from a Band Tablet, whose library, session-creation, Display Group casting, and group-membership access is selected explicitly before pairing. Pairing status is checked until redemption or expiry; the selected Display Group is applied after a Display redeems its code.

Library and session sharing reuse the same named-subject access list. Session roles are presented as follower, operator, and host; library roles as viewer, editor, and owner.
