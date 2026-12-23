# Musicociel

Musicociel is a ChordPro song viewer/server with git-backed libraries and live
sessions. This workspace contains reusable TypeScript packages and the Node
`musicociel` CLI. The SvelteKit client is delivered separately.

```sh
npm ci
npm run build
npm test
node packages/musicociel/bin/musicociel.js ./songs
```

Each package has a short README with its public purpose and a minimal usage
example.
