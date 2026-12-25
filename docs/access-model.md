# Access model

## Subjects

| Subject   | Identity                                | Rights                                        |
| --------- | --------------------------------------- | --------------------------------------------- |
| Localhost | Requests from a loopback host           | Superuser; all scope rights                   |
| Device    | A registered device with a bearer token | Direct grants plus app-defined implied rights |
| Anonymous | A request without a valid device token  | No rights                                     |

Invalid or revoked device tokens resolve to anonymous. Link redemption requires a registered device.

## Scopes and rights

Rights are stored as direct grants per device and scope. `@musicociel/auth` treats scope names and rights as opaque strings; the Musicociel app provides the rights registry and expansion callback.

The server `display` right marks a device as a named display. Display scopes may only be granted by a server administrator. In server, library, and session scopes, `admin` is the only right that permits managing access links or device grants. Display scopes use `display:<id>` with `use`; only a server administrator manages them.

| Scope            | Direct rights                                                          | Implied rights                                                                                                    |
| ---------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `server`         | `admin`, `edit`, `createSessions`, `display`                           | `admin` implies every right in every scope; `edit` implies `edit` and `view` in every library                     |
| `library:<name>` | `view`, `edit`, `admin`                                                | `admin` implies `edit`; `edit` implies `view`                                                                     |
| `session:<room>` | `view`, `setSlide`, `setSong`, `editPlan`, `listParticipants`, `admin` | `admin` implies every session right; `setSong` implies `setSlide` and `view`; other non-admin rights imply `view` |
| `display:<id>`   | `use`                                                                  | None                                                                                                              |

Implications are transitive. They affect authorization checks and API serialization, not the direct grants returned for editing. A server `createSessions` grant implies no other right.

## Operations and preconditions

| Operation              | Preconditions and effect                                                                                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read a public library  | No device right required                                                                                                                                                                                                                                  |
| Read a private library | Effective `view`, `edit`, or `admin` in that library; server `edit`/`admin`; or a pinned plan song reachable through a session the device can view                                                                                                        |
| Edit a grant           | `PATCH /api/auth/devices/:id/grants` adds/removes only the supplied rights. Principal must administer the scope and hold every changed right (including implied rights). Unchanged rights are preserved; a principal cannot remove its own `admin`.       |
| Create a link          | One to sixteen unique, nonempty scopes (at most 200 characters); every grant has at least one valid right. Principal must administer every scope and hold every granted right.                                                                            |
| List links             | Only non-revoked links whose every scope the principal administers, optionally filtered to links containing that scope. A secret is included only when the principal administers and can grant every listed right.                                        |
| Update a link          | Link must be active and the principal must administer every scope; replacement grants follow the create-link authorization rule. Changes affect future redeemers only.                                                                                    |
| Rotate a link          | Link must be active and the principal must administer every scope. The prior secret is invalidated; rights already granted remain.                                                                                                                        |
| Revoke a link          | Link must be active and the principal must administer every scope. Revocation blocks future redemption and leaves existing grants unchanged.                                                                                                              |
| Redeem a link          | Secret must be active, unexpired, within its use limit, and presented by a registered device. One grant record is created per link scope. Re-redemption returns that device's current grants from the link without restoring removed rights.              |
| Assign a named display | The assigner needs `use` on the display and session `admin` on the target session. Taking over another session also requires `admin` on the replaced session, unless the assigner is a server admin. Assignment grants the display direct session `view`. |
| Clear a display        | The assigner needs `use` on the display and session `admin` on its assigned session, unless the assigner is a server admin. Assignments are cleared when a session ends or the display is revoked or loses the server `display` right.                    |
| List visible devices   | `GET /api/auth/devices` includes devices with grants in administered scopes, participants in sessions where the principal has `listParticipants`, and all devices for server admins. Returned grant rows include only administered scopes.                |
| Remove a scope         | Grants in that scope are removed. A multi-scope link retains its other scopes; links with no grants left are removed.                                                                                                                                     |

Link HTTP endpoints accept bodies up to 8 KB. Other auth endpoints retain the 1 KB body limit. Old single-scope on-disk links are not migrated; invalid link records are dropped by validation.

## Invariants and test references

| ID  | Invariant                                                                                                                                                       | Coverage                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| I1  | A non-superuser operation cannot grant a right outside that principal's effective rights in the scope at the time of the operation.                             | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` multi-scope lifecycle and grant-subset tests |
| I2  | Revoked, rotated-away, expired, or exhausted links grant nothing.                                                                                               | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` rotation, expiration, and max-use tests      |
| I3  | Rights are isolated by scope except for the explicit server-admin and server-edit implications.                                                                 | `packages/auth/test/access-model.test.ts`; `packages/musicociel/test/rights.test.ts`                                      |
| I4  | A private library is unreadable without a qualifying library/server right or a pinned song in a viewable session.                                               | `packages/musicociel/test/server.test.ts` private-library and pinned-plan cases                                           |
| I5  | A principal cannot remove its own `admin` right.                                                                                                                | `packages/auth/test/auth.test.ts`, “enforces link and grant rights subsets and prevents self-lockout”                     |
| I6  | Only a principal with `admin` in every link scope can list, inspect, or manage the link.                                                                        | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` mixed-scope listing tests                    |
| I7  | Anonymous principals have no rights, and redemption requires a registered device.                                                                               | `packages/auth/test/access-model.test.ts`; `packages/auth/test/auth.test.ts` redemption tests                             |
| I8  | A display shows a session only when the assigner had `use` on that display and session `admin` on the target and, absent server admin, the session it replaced. | `packages/musicociel/test/server.test.ts`, named display authorization coverage                                           |
| I9  | A grant edit changes only requested rights, and every accepted edit can be undone by the acting principal.                                                      | `packages/auth/test/access-model.test.ts` randomized undo property                                                        |
| I10 | Non-superuser admins cannot demote a session creator or the device that granted them admin in that scope; server admins and localhost can override.             | `packages/musicociel/test/server.test.ts`; `packages/auth/test/auth.test.ts` provenance tests                             |
| I11 | Device listings reveal grant details only for scopes the caller administers.                                                                                    | `packages/auth/test/auth.test.ts` visible-device scope tests                                                              |

## Formal review findings

- Link revocation previously had a grant-removal option. It was removed: revocation now invalidates only the link, and the lifecycle tests assert existing rights remain.
- Multi-scope updates notify every old and new scope; link creation, rotation, and revocation notify each associated scope.
- A removed library/session scope is stripped from links while other grants on the same link remain. This preserves unrelated access and is covered by scope-removal tests.
- Review found session and library link creation had been moved to the central Access page, losing the originating scope and its default preset. The embedded manager is restored with scope-filtered lists and direct-right preset grants; central Access remains available as a separate entry point.
- The rights picker keeps implied locked rights display-only; removing a parent grant does not promote those implications into direct grants. The pure rights-helper tests cover this behavior.
- No unresolved access-model issue was found in this review. Randomized operation sequences exercise the invariants above with a fixed seed for reproducibility.
- Named display authorization is checked at assignment time, including usable-display filtering, target-session sharing, busy-display takeover refusal, and the server-admin override.
