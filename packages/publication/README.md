# @musicociel/publication

Builds a content-hashed publication manifest and incrementally synchronizes
published files into any cache store.

```ts
import { buildPublication } from "@musicociel/publication/build";
const manifest = buildPublication(files, commit);
```
