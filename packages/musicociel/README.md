# musicociel

Node server and command-line app for ChordPro libraries, git-backed editing,
publications and live sessions.

```sh
npx musicociel
```

`startServer({ libraries, dataDir, port, host })` is also available as a
framework-independent Node API.

Without a CLI library, the server starts with no songs. Use `--lib name=path`
to expose an existing directory as a public CLI library. Libraries created in
the web interface are managed under `data/libraries/<name>` and never accept a
filesystem path from the UI. Run `musicociel --help` for all CLI options.

On first start, while no admin account exists, the server prints a single-use
first-admin link to create one. It expires after 15 minutes. Afterwards, admins
manage users, groups, devices, Display Groups and Guest QR links from
**Access**.

Users sign in with local accounts and/or configured OIDC providers. Devices are
paired and use a per-server token carried in a signed cookie; guests use
temporary pass links. Localhost has no implicit rights. Revoking a grant or
device refreshes connected live-session access.

Behind a reverse proxy, set `trustProxy: true` in `config.yml` or
`MUSICOCIEL_TRUST_PROXY=1` so sign-in throttling uses the client IP from
`X-Forwarded-For`. The CLI's `--pair` option prints a one-use access link and
terminal QR.

Application URLs use hash routes, with parameters after the second `#`, such
as `/#/join#i=…` and `/#/login#reset=…`.

The client reads page-relative `ui.json` instead of `/server.json`. On a server,
disable account or session features with an inline `ui` object in `config.yml`:

```yaml
ui:
  features:
    sessions: false
```

Server overrides cannot enable features or change the server's library URLs.
Move any previous server `ui.yml` contents under this inline `ui` key.
`config.yml` is strictly validated: unknown keys, snake_case aliases, wrong
value types and inline secrets stop the server at startup.

`musicociel publish [source...] --out <dir>` builds a static site; without
sources, it publishes an empty app. Static publishing accepts `--ui <file>` to
change library URLs or disable local features, but cannot enable server
features.

The package exports JSON schemas as `musicociel/schemas/...` (stored in `lib/schemas/`):

- `config.schema.json` for the server `config.yml`
- `publish-ui.schema.json` for a static publishing `ui.yml`
- `ui-config.schema.json` for the generated `ui.json`

Server UI overrides are embedded in `config.schema.json` rather than exported
as a separate schema.

For example, an editor using yaml-language-server can use:

```yaml
# yaml-language-server: $schema=./node_modules/musicociel/lib/schemas/config.schema.json
```

Releases are made manually with the GitHub Actions **Release** workflow using
a semver version such as `0.1.0`. GitHub Pages and the coupled npm/Docker
targets can be selected independently; the npm package and container image are
always published together. The workflow builds the application once inside the
container image, then uses that image to produce the npm package and static
site. The semver git tag is created only when the npm/Docker target is
selected.
