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

The CLI does not print access links during normal startup. Open the localhost
interface to manage devices and create scoped links, or run `musicociel --pair`
to print one server-access link and terminal QR. `--pair=edit` and
`--pair=edit,createSessions` select the rights on that single-use link; it
expires after 15 minutes.

Devices authenticate with a per-server token. Scoped grants come from
multi-use access links or the localhost rights editor. Revoking a grant or
device refreshes connected live-session access. Loopback clients are trusted
as `localhost`; do not run Musicociel behind a reverse proxy because proxying
can make non-local clients appear trusted.
