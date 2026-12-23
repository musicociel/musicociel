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

The CLI does not print access links on normal startup. Use `--pair` to create
and print a single-use server-access link and terminal QR.

Each package has a short README with its public purpose and a minimal usage
example.
