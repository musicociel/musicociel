# Access model

## Subjects and principals

A request principal may carry a registered device (`device:<id>`), a signed-in user (`user:<id>`), both, or neither. Effective rights are the union of matching grants across the principal's subjects:

| Subject         | Identity                                                       | Rights                                            |
| --------------- | -------------------------------------------------------------- | ------------------------------------------------- |
| `device:<id>`   | Registered device via bearer token or `HttpOnly` device cookie | Direct grants, group grants, and implications     |
| `user:<id>`     | Signed-in user (local account or OIDC)                         | Direct grants, group grants, and implications     |
| `group:<id>`    | Reusable permission set containing users and/or devices        | Inherited by every member subject                 |
| `authenticated` | Any signed-in user                                             | Direct grants and implications                    |
| `anonymous`     | Every request (including unauthenticated requests)             | Direct grants and implications (empty by default) |

There are **no implicit `localhost` rights**. Every request is authorized solely by its credentials and grants. Invalid or revoked device tokens resolve to no device.

### Bootstrap and recovery

- **First run:** When the server starts with zero `server:admin` grants (and `bootstrap` is not disabled), it creates one single-use, 15-minute `server:admin` link and prints its URL and QR code on stdout.
- **Declarative admins:** `--admin <subject>` (repeatable) or `config.admins` seeds `server:admin` grants at startup (e.g. `user:<id>` or `group:<id>`).
- **Break-glass recovery:** `--pair=admin` generates a single-use, 15-minute `server:admin` link at any time.

### Device verification and anti-spoofing

- Every device receives a short, unforgeable verification code derived from its ID (`XXXX-XX`), shown on the device itself and in the Devices tab so an administrator can verify the physical device before granting rights.
- Administrators can set a trusted **label** (`PATCH /api/auth/devices/:id`) that the device cannot overwrite. Unlabelled devices are marked `Self-named` alongside their verification code.
- Named displays always show their trusted admin label (or verification code if unlabelled), never their self-chosen name.

## Scopes and rights

Rights are stored as direct grants per subject and scope. `@musicociel/auth` treats scope names and rights as opaque strings; the Musicociel app provides the rights registry and expansion callback.

The server `display` right marks a device as a named display. **`server:admin` does not imply `server:display`**: a device becomes a named display only when `display` is explicitly granted. Display scopes (`display:<id>` with `use`) may only be granted by a server administrator. In server, library, and session scopes, `admin` is the only right that permits managing access links or grants.

| Scope            | Direct rights                                                          | Implied rights                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server`         | `admin`, `edit`, `createSessions`, `display`                           | `admin` implies `edit`, `createSessions`, and every right in all non-server scopes (never `server:display`); `edit` implies `edit` and `view` in every library |
| `library:<name>` | `view`, `edit`, `admin`                                                | `admin` implies `edit`; `edit` implies `view`                                                                                                                  |
| `session:<room>` | `view`, `setSlide`, `setSong`, `editPlan`, `listParticipants`, `admin` | `admin` implies every session right; `setSong` implies `setSlide` and `view`; other non-admin rights imply `view`                                              |
| `display:<id>`   | `use`                                                                  | None                                                                                                                                                           |

Implications are transitive. They affect authorization checks and API serialization, not the direct grants returned for editing. A server `createSessions` grant implies no other right.

## Groups

Groups (`POST /api/auth/groups`, `PATCH /api/auth/groups/:id`, `PATCH /api/auth/groups/:id/grants`, `DELETE /api/auth/groups/:id`) hold direct grants and contain any combination of `device:<id>` and `user:<id>` subjects. Only a `server:admin` can create, edit, or delete groups, manage group membership, or create links that assign groups.

## Operations and preconditions

| Operation              | Preconditions and effect                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read a public library  | No right required                                                                                                                                                                                                                                                                                                         |
| Read a private library | Effective `view`, `edit`, or `admin` in that library; server `edit`/`admin`; or a pinned plan song reachable through a session the principal can view                                                                                                                                                                     |
| Edit a grant           | `PATCH /api/auth/devices/:id/grants` or `/api/auth/groups/:id/grants` adds/removes only the supplied rights. Principal must administer the scope and hold every changed right. Unchanged rights are preserved; a principal cannot remove its own `admin` or remove the last `server:admin`.                               |
| Create a link          | Direct grants (0–16 unique scopes) and/or `groups` (0–16 group IDs), with at least one grant or group. Principal must administer every scope and hold every granted right (and be `server:admin` when assigning groups). `target` is `any`, `user`, or `device` (auto-forced to `device` when granting `server:display`). |
| List links             | Only non-revoked links whose every scope the principal administers (and `server:admin` if the link includes groups), optionally filtered to a scope. A secret is included only when the principal can grant every listed right and group.                                                                                 |
| Update a link          | Link must be active and manageable by the principal. Supports toggling `disabled` (pausing without losing URL/QR or existing grants), updating `target`, label, expiry, max uses, grants, and groups. Changes affect future redeemers only.                                                                               |
| Rotate a link          | Link must be active and manageable by the principal. The prior secret is invalidated; rights already granted remain.                                                                                                                                                                                                      |
| Revoke a link          | Link must be active and manageable by the principal. Revocation blocks future redemption and leaves existing grants unchanged.                                                                                                                                                                                            |
| Redeem a link          | Secret must be active, enabled, unexpired, and within its use limit. `target: "user"` requires a signed-in user; `target: "device"` always attaches to the device; `target: "any"` attaches to the requested target (`user` or `device`). Re-redemption returns current grants without restoring removed rights.          |
| Reconnect a display    | `POST /api/auth/devices/:id/reconnect` (server admin only) creates a 1-use, 15-minute `device`-targeted link that rotates the target device's token in place (setting a new `HttpOnly` cookie), preserving its `device:<id>`, `display:<id>`, label, and grants.                                                          |
| Assign a named display | The assigner needs `use` on the display and session `admin` on the target session. Taking over another session also requires `admin` on the replaced session, unless the assigner is a server admin. Assignment grants the display direct session `view`.                                                                 |
| Clear a display        | The assigner needs `use` on the display and session `admin` on its assigned session, unless the assigner is a server admin. Assignments are cleared when a session ends or the display is revoked or loses the server `display` right.                                                                                    |
| List visible devices   | `GET /api/auth/devices` includes devices with grants in administered scopes, participants in sessions where the principal has `listParticipants`, and all devices for server admins. Returned grant rows include only administered scopes.                                                                                |
| Remove a scope         | Grants in that scope are removed. A multi-scope link retains its other scopes or groups; links with no grants or groups left are removed.                                                                                                                                                                                 |

Link HTTP endpoints accept bodies up to 8 KB. Other auth endpoints retain the 1 KB body limit.

## Invariants and test references

| ID  | Invariant                                                                                                                                                       | Coverage                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| I1  | A non-superuser operation cannot grant a right outside that principal's effective rights in the scope at the time of the operation.                             | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` multi-scope lifecycle and grant-subset tests     |
| I2  | Revoked, disabled, rotated-away, expired, or exhausted links grant nothing.                                                                                     | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` rotation, disable, expiration, and max-use tests |
| I3  | Rights are isolated by scope except for the explicit server-admin (excluding `server:display`) and server-edit implications.                                    | `packages/auth/test/access-model.test.ts`; `packages/musicociel/test/rights.test.ts`                                          |
| I4  | A private library is unreadable without a qualifying library/server right or a pinned song in a viewable session.                                               | `packages/musicociel/test/server.test.ts` private-library and pinned-plan cases                                               |
| I5  | A principal cannot remove its own `admin` right, and no operation can remove or revoke the last `server:admin`.                                                 | `packages/auth/test/auth.test.ts` self-lockout and last-admin protection tests                                                |
| I6  | Only a principal with `admin` in every link scope (and `server:admin` for group links) can list, inspect, or manage the link.                                   | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` mixed-scope and group-link tests                 |
| I7  | Anonymous principals have no default rights (no implicit `localhost` superuser), and redemption requires a valid target subject.                                | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` redemption and no-localhost tests                |
| I8  | A display shows a session only when the assigner had `use` on that display and session `admin` on the target and, absent server admin, the session it replaced. | `packages/musicociel/test/server.test.ts`, named display authorization coverage                                               |
| I9  | A grant edit changes only requested rights, and every accepted edit can be undone by the acting principal.                                                      | `packages/auth/test/access-model.test.ts` randomized undo property                                                            |
| I10 | Non-superuser admins cannot demote a session creator or the device that granted them admin in that scope; server admins can override.                           | `packages/musicociel/test/server.test.ts`; `packages/auth/test/auth.test.ts` provenance tests                                 |
| I11 | Device listings reveal grant details only for scopes the caller administers.                                                                                    | `packages/auth/test/auth.test.ts` visible-device scope tests                                                                  |

## Formal review findings

- Link revocation previously had a grant-removal option. It was removed: revocation now invalidates only the link, and the lifecycle tests assert existing rights remain.
- Multi-scope updates notify every old and new scope; link creation, rotation, and revocation notify each associated scope.
- A removed library/session scope is stripped from links while other grants or groups on the same link remain. This preserves unrelated access and is covered by scope-removal tests.
- Review found session and library link creation had been moved to the central Access page, losing the originating scope and its default preset. The embedded manager is restored with scope-filtered lists and direct-right preset grants; central Access remains available as a separate entry point.
- The rights picker keeps implied locked rights display-only; removing a parent grant does not promote those implications into direct grants. The pure rights-helper tests cover this behavior.
- No unresolved access-model issue was found in this review. Randomized operation sequences exercise the invariants above with a fixed seed for reproducibility.
- Named display authorization is checked at assignment time, including usable-display filtering, target-session sharing, busy-display takeover refusal, explicit `server:display` gating (not implied by `server:admin`), trusted admin labels, and the server-admin override.
