# Musicociel

Musicociel is a ChordPro song viewer/server with git-backed libraries and live
sessions. This workspace contains reusable TypeScript packages and the Node
`musicociel` CLI. The SvelteKit client is delivered separately.

```sh
npm ci
npm run build
npm test
node packages/musicociel/bin/musicociel.js
```

On first start there are no configured libraries or songs. Add a managed
library in the web UI, or provide a public CLI library with `--lib
name=path`; managed libraries are stored under the server data directory, and
the UI never accepts filesystem paths. Run the CLI with `--help` for options.

On first start, while no admin exists, the server prints a single-use
first-admin link that expires after 15 minutes. Afterwards, admins manage
users, groups, devices, Display Groups and Guest QR links from **Access**.
Application URLs use hash routes, with parameters after the second `#`, such
as `https://music.example/#/join#i=…` and `https://music.example/#/login#reset=…`.
The client reads page-relative `ui.json` for its library URLs and enabled
features.

For internet-facing production behind Traefik, including TLS, secrets, backups
and upgrades, see [deploy/PRODUCTION.md](deploy/PRODUCTION.md). The
[local-peer example](deploy/LOCAL_PEER.md) is an advanced failover setup, not
the starting point for a single server.

Each package has a short README with its public purpose and a minimal usage
example.
