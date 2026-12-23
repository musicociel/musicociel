# @musicociel/plain-yaml

Parses restricted YAML 1.2 data and edits documents while retaining comments,
ordering and presentation.

```ts
import { parse, edit, stringify } from "@musicociel/plain-yaml";
const document = parse("title: Song");
```
