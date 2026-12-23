# @musicociel/git-server

Node git working-copy operations backed by the system `git` executable,
including read API support and guarded file commits.

```ts
import { openWorkingCopy } from "@musicociel/git-server";
const library = await openWorkingCopy("./songs", { init: true });
console.log(await library.head());
```
