import * as m from "./paraglide/messages.js";
import type { SongFormat } from "../../core/index.js";

function xmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function songTemplate(
  format: SongFormat | undefined,
  title: string = m.newSong(),
): string {
  if (format === "abc") {
    return `X:1\nT: ${title}\nM:4/4\nL:1/4\nK:C\nC4 |\n`;
  }
  if (format === "nwctxt") {
    return `!NoteWorthyComposer(2.751)\n|SongInfo|Title:"${title.replaceAll('"', "'")}"\n|AddStaff|Name:"Melody"|Label:"Melody"\n|Clef|Type:Treble\n|Key|Signature:|Tonic:C\n|TimeSig|Signature:4/4\n|Note|Dur:Whole|Pos:-2\n|Bar\n!NoteWorthyComposer-End\n`;
  }
  if (format === "opensong") {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<song>\n  <title>${xmlText(title)}</title>\n  <lyrics></lyrics>\n</song>\n`;
  }
  return `{title: ${title}}\n\n`;
}
