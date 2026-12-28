import type { SongSection } from "@musicociel/chordpro";
import * as m from "./paraglide/messages.js";

export function sectionLabel(
  section: SongSection,
  allSections: SongSection[] = [section],
): string {
  if (section.label) return section.label;
  if (section.continued) return "";

  const type = section.type.toLowerCase().replaceAll("_", "-");
  if (type === "paragraph" || type === "abc") return "";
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

export function continuedSectionDetails(
  section: SongSection,
  allSections: SongSection[],
): { title: string; part: number } | undefined {
  if (!section.continued) return undefined;
  const position = allSections.findIndex(
    (candidate) => candidate.index === section.index,
  );
  if (position < 0) return undefined;
  let parentIndex = -1;
  for (let index = position - 1; index >= 0; index -= 1) {
    const candidate = allSections[index]!;
    if (candidate.type === section.type && !candidate.continued) {
      parentIndex = index;
      break;
    }
  }
  if (parentIndex < 0) return undefined;
  const parent = allSections[parentIndex]!;
  const title = sectionLabel(parent, allSections);
  if (!title) return undefined;
  const part =
    allSections
      .slice(parentIndex + 1, position + 1)
      .filter(
        (candidate) => candidate.type === section.type && candidate.continued,
      ).length + 1;
  return { title, part };
}
