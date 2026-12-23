# @musicociel/chordpro

Lossless ChordPro parsing and formatting, structural section extraction and
chord transposition.

`sectionLines(song, section)` returns the section's inclusive source-line range,
including environment markers and any comment directive used as its label.

```ts
import { parse, format, transpose } from "@musicociel/chordpro";
const song = parse("{title: Song}\n[G]Hello");
format(transpose(song, 2));
```
