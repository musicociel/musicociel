import type { SongSection } from "@musicociel/chordpro";
import * as m from "./paraglide/messages.js";

export function sectionLabel(
  section: SongSection,
  allSections: SongSection[] = [section],
): string {
  if (section.continued) return "";
  if (section.label) return section.label;

  const type = section.type.toLowerCase().replaceAll("_", "-");
  const verse = /^verse(?:-?(\d+))?$/.exec(type);
  if (verse) {
    const previousVerses = allSections.filter(
      (candidate) =>
        /^verse(?:-?\d+)?$/.test(candidate.type.toLowerCase()) &&
        !candidate.continued &&
        candidate.index <= section.index,
    ).length;
    return m.sectionVerse({
      number: Number(verse[1]) || previousVerses || 1,
    });
  }
  if (type === "chorus") return m.sectionChorus();
  if (type === "bridge") return m.sectionBridge();
  return type.replaceAll("-", " ");
}
