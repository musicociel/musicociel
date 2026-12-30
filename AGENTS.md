# Musicociel — Repository & Architectural Rules

Concise reference for working in `musicociel/musicociel`. Describes only implemented architecture and conventions on `main`; see `docs/access-model.md` for full auth details.

## Runtime & Repository

- **Node.js**: current LTS only (`>= 26`, see `.nvmrc` and `engines`).
- **Git object format**: SHA-256 repository (`git init --object-format=sha256` for local repos).
- **Pre-release**: no backward compatibility or data migrations unless explicitly requested.

## Package Architecture (enforced by `eslint.config.js`)

- **Generic packages** (`@musicociel/plain-yaml`, `@musicociel/git-server`, `@musicociel/publication`, `@musicociel/auth`, `@musicociel/live`, `@musicociel/repository`): must remain framework-agnostic with zero Musicociel domain knowledge. Do not import `@musicociel/chords`, `@musicociel/chordpro`, `@musicociel/format`, `musicociel`, `svelte`, `@sveltejs/*`, or `$app/*`.
- **Shared UI package** (`@musicociel/ui`): generic Svelte primitives and theme tokens with zero auth or Musicociel domain knowledge and no built-in user-facing messages.
- **Auth UI package** (`@musicociel/auth-ui`): generic server-served authentication and access-management UI; no Musicociel application or SvelteKit dependencies.
- **Domain packages** (`@musicociel/chords`, `@musicociel/chordpro`, `@musicociel/opensong`, `@musicociel/abc`, `@musicociel/format`, `@musicociel/paginate`, `@musicociel/multitrack`): pure TypeScript libraries reusable outside the app.
- **Browser-safe app logic** (`packages/musicociel/src/core/`, `src/protocol/`, `src/client/lib/`): no `node:*`, no server packages (`@musicociel/git-server`, `@musicociel/auth/server`, `@musicociel/live/server`), and no `svelte` / `@sveltejs/*` / `$app/*` imports. Only Svelte components and routes depend on SvelteKit.
- **Server & CLI** (`packages/musicociel/src/server/`, `packages/musicociel/bin/musicociel.js`): composes the generic and domain packages.

## Access Model & Security

- Auth is built on `@musicociel/auth` + Musicociel's `AuthPolicy` (`packages/musicociel/src/protocol/rights.ts`). Local accounts, OIDC providers, temporary Guest Passes, and paired Devices coexist simultaneously (no mutually exclusive auth modes).
- `localhost` has **no implicit privileges**. Normal startup never prints access links or QR codes (use `--pair` for a one-use server access link).
- `server:admin` does **not** imply `display:<id>:output`; screen output requires `display:<id>:output` (and Display Group membership for casting).
- Devices and passes can never hold `server:admin` or authentication-method rights. Other first-start public/Git/pass/device restrictions are seeded access locks in `packages/musicociel/src/protocol/default-access.ts`, not hidden predicates.
- **Library paths**: the UI/API never registers arbitrary filesystem paths. Managed libraries live under the server data directory; external paths are CLI-only (`--lib name=path`).
- **Git smart-HTTP** (`/git/<library>`): enforces `git_pull`/`git_push`/`git_push_force` rights and blocks working-tree hooks / `refs/replace` bypasses.
- **Secrets**: read only from files whose paths are configurable (`cookieSecretFile`, `smtp.passwordFile`, OIDC `clientSecretFile`, `peer.tokenFile`, `peer.peers[].tokenHashFile`), or from stdin (CLI passwords); never from environment variables, command-line arguments, or inline values. Store only a hash when the clear-text value is not needed.

## Browser, LAN & UI Rules

- **Insecure contexts (plain HTTP on LAN IPs)**: client code must work over plain HTTP on non-loopback IPs. Never call `crypto.randomUUID` or `crypto.subtle` directly (blocked by ESLint; use fallbacks). Test insecure-context flows via a non-loopback IP, not `localhost`.
- **i18n & dates**: all user-facing text goes through Paraglide (`messages/`). Never call `toLocaleString`, `toLocaleDateString`, or `toLocaleTimeString` (blocked by ESLint; use `formatDate` / `formatDateTime` in `packages/musicociel/src/client/lib/format-date.ts`).
- **Layout & UX**: phone-first and space-efficient — song content fills most of the viewport, secondary actions live in menus, no useless scrollbars, and loading indicators must never cause layout shift (reserve space or overlay).
- **Consistent title bar**: every app page (excluding fullscreen display outputs `/projector`, `/obs`, `/display`) must render a consistent title bar with `<HeaderStart />` containing the logo (`BrandMark`), global search button (`HeaderSearchButton`), and back-to-current-live-session button (`CurrentSessionButton` when a live session is active).
- **Local/remote parity & code sharing**: local features (browser-local libraries, mounted folders, opened files, local live sessions) must behave the same as their remote counterparts (as much as possible) and share code paths (`RepositoryRegistry`, unified session lists, `current-session` store) instead of parallel UIs or duplicated branches.
- **Setlist/session parity & code sharing**: setlist and session features must behave consistently and share as much code as possible (shared song-list editor, entry key/capo/comment and inline-song editors, unified viewer/editor shell, unified `current-list` store, `GlobalSearch` for adding songs, and cross-library/inline song support) instead of parallel UIs or duplicated logic.
- **Component reuse**: use a search picker (never a native `<select>`) for song selection, and reuse shared UI components for identical functions (e.g. grants/rights editors) instead of building parallel UIs.

## Performance & Efficiency

- **Lightweight runtime & UI**: prefer native Node/Web APIs and existing workspace packages over adding dependencies; avoid client bundle bloat, redundant re-renders, or full page reloads when state updates suffice.
- **Fast, non-redundant scripts & CI**: compose `package.json` scripts via `npm run` instead of repeating commands; avoid triggering full Vite bundles during unit-test or typecheck loops; keep tests isolated and parallelizable with no fixed sleeps.

## Commands & Workflow

- **Build**: `npm run build` (full build) or `npm run build:ts` (TypeScript/Paraglide/SvelteKit outputs only, enough for unit tests and typecheck).
- **Iteration**: `npm test -- <file>` and targeted E2E via `npm run test:e2e -- <spec>` (run `npm run build:ts` or `npm run build` first when generated/built outputs changed).
- **Pre-push checks** (matching CI, runs `build:ts` once): `npm run build && npm run test:package && npm run lint && npm run typecheck && npm run format:check && npm test`, plus the full `npm run test:e2e` once before pushing.
- **Code quality**: factor shared logic to avoid duplication and include unit/E2E tests.
- **PR branches**: keep one squashed commit per PR branch; when rebasing a stack, push with `--force-with-lease`. Do not commit external design specs or unrelated files.
