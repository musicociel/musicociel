# @musicociel/format

The v0.1 `.musicociel` setlist format, comment-preserving entry edits, and safe
relative reference resolution.

```ts
import { parseSetlist, addEntry } from "@musicociel/format";
const setlist = parseSetlist(text);
const edited = addEntry(text, { extends: "songs/song.cho" });
```
