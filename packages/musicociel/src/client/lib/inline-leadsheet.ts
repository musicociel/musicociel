import type { InlineLeadsheetType } from "@musicociel/format";
import type { SongFormat } from "../../core/index.js";

export function inlineLeadsheetTypeForSongFormat(
  format: SongFormat | undefined,
): InlineLeadsheetType {
  return format === "opensong" || format === "abc" || format === "nwctxt"
    ? format
    : "chordpro";
}
