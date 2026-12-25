import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";
import {
  parse as parseChordPro,
  type ChordProSong,
} from "@musicociel/chordpro";

export interface OpenSongVerseLyrics {
  verse?: string;
  parts: string[];
}

export interface OpenSongChord {
  chord?: string;
  width?: number;
}

export interface OpenSongSectionHeader {
  type: "[";
  name: string;
}

export interface OpenSongChordsAndLyrics {
  type: ".";
  lyrics?: OpenSongVerseLyrics[];
  chords?: OpenSongChord[];
}

export interface OpenSongComment {
  type: ";";
  content: string;
}

export interface OpenSongSeparation {
  type: "---" | "-!!" | "";
}

export type OpenSongLyricsLine =
  | OpenSongSectionHeader
  | OpenSongChordsAndLyrics
  | OpenSongComment
  | OpenSongSeparation;

export interface OpenSongSong {
  title?: string;
  author?: string;
  copyright?: string;
  hymn_number?: string;
  tempo?: string;
  timesig?: string;
  ccli?: string;
  user1?: string;
  user2?: string;
  user3?: string;
  key?: string;
  aka?: string;
  key_line?: string;
  lyrics: OpenSongLyricsLine[];
  capo?: number;
  capo_print?: boolean;
  presentation?: string[];
}

const simpleElements = [
  "title",
  "author",
  "copyright",
  "hymn_number",
  "tempo",
  "timesig",
  "ccli",
  "user1",
  "user2",
  "user3",
  "key",
  "aka",
  "key_line",
] as const satisfies readonly (keyof OpenSongSong)[];

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  ignoreDeclaration: true,
});

const newLinePattern = /\r\n|\n\r|\r|\n/u;
const chordPattern = /[^\s|]+/gu;
const correctLyricsFirstCharacterPattern = /^[0-9 ]$/u;
const removeUnderscoresPattern = /_+/gu;
const replacePipesPattern = /\|/gu;
const trailingWhitespacePattern = /\s+$/u;
const trailingOpenSongPaddingPattern = /[\s_]+$/u;
const nonWhitespaceAtEndPattern = /[^\s]$/u;
const whitespacePattern = /\s+/u;

export function removeControlChars(text: string): string {
  return text
    .replace(removeUnderscoresPattern, "")
    .replace(replacePipesPattern, " ")
    .replace(trailingWhitespacePattern, " ");
}

export function parseLyrics(lyrics: string): OpenSongLyricsLine[] {
  const lines = lyrics.split(newLinePattern);
  const content: OpenSongLyricsLine[] = [];
  let lastChordLineHasUnnumberedLyrics = false;

  for (let curLine of lines) {
    curLine = curLine.trimEnd();
    const firstCharacter = curLine.charAt(0);

    if (firstCharacter === "[" && curLine.charAt(curLine.length - 1) === "]") {
      content.push({
        type: "[",
        name: curLine.substring(1, curLine.length - 1),
      });
    } else if (firstCharacter === ";") {
      content.push({ type: ";", content: curLine.substring(1) });
    } else if (curLine === "---" || curLine === "-!!" || curLine === "") {
      content.push({ type: curLine });
    } else if (firstCharacter === ".") {
      let currentOffset = 0;
      let chords: OpenSongChord[] = [{}];
      for (const match of curLine.substring(1).matchAll(chordPattern)) {
        const offset = match.index!;
        if (offset === 0) {
          chords = [];
        } else {
          chords[chords.length - 1]!.width = offset - currentOffset;
        }
        chords.push({ chord: match[0] });
        currentOffset = offset;
      }
      content.push({ type: ".", chords });
      lastChordLineHasUnnumberedLyrics = false;
    } else {
      const curLyrics = curLine.substring(1);
      const parts: string[] = [];
      let lastChordOffset = 0;
      const firstCharacterIsLyric =
        !correctLyricsFirstCharacterPattern.test(firstCharacter);
      let firstPart = true;
      const addPart = (
        width: number | undefined,
        offsetIncludesFirstCharacter = true,
      ) => {
        if (width && width > 0 && lastChordOffset < curLyrics.length) {
          const includeFirstCharacter = firstPart && firstCharacterIsLyric;
          const nextOffset =
            lastChordOffset +
            width -
            (includeFirstCharacter && offsetIncludesFirstCharacter ? 1 : 0);
          const text = `${includeFirstCharacter ? firstCharacter : ""}${curLyrics.substring(lastChordOffset, nextOffset)}`;
          lastChordOffset = nextOffset;
          parts.push(text);
          firstPart = false;
        }
      };
      const lastLine = content.at(-1);
      const verse = /^[1-9]$/u.test(firstCharacter)
        ? firstCharacter
        : undefined;
      const chordLine =
        lastLine?.type === "." &&
        lastLine.chords &&
        (verse !== undefined || !lastChordLineHasUnnumberedLyrics)
          ? lastLine
          : undefined;

      if (!chordLine) {
        content.push({
          type: ".",
          lyrics: [{ ...(verse ? { verse } : {}), parts }],
        });
        if (curLyrics.length > lastChordOffset)
          addPart(curLyrics.length - lastChordOffset, false);
        if (firstCharacterIsLyric && parts.length === 0 && firstCharacter)
          parts.push(firstCharacter);
      } else {
        for (const chord of chordLine.chords ?? []) addPart(chord.width);
        if (!chordLine.lyrics) chordLine.lyrics = [];
        const fixFirstCharacter =
          !correctLyricsFirstCharacterPattern.test(firstCharacter);
        chordLine.lyrics.push({
          ...(fixFirstCharacter || firstCharacter === " "
            ? {}
            : verse
              ? { verse }
              : {}),
          parts,
        });
        if (verse === undefined) lastChordLineHasUnnumberedLyrics = true;
        if (curLyrics.length > lastChordOffset)
          addPart(curLyrics.length - lastChordOffset, false);
        if (firstCharacterIsLyric && parts.length === 0 && firstCharacter)
          parts.push(firstCharacter);
      }
    }
  }
  return content;
}

function firstValue(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function textValue(value: unknown): string {
  const first = firstValue(value);
  if (typeof first === "string") return first;
  if (typeof first === "number") return String(first);
  if (first && typeof first === "object" && "#text" in first)
    return textValue((first as Record<string, unknown>)["#text"]);
  return "";
}

function elementRecord(value: unknown): Record<string, unknown> | undefined {
  const first = firstValue(value);
  return first && typeof first === "object"
    ? (first as Record<string, unknown>)
    : undefined;
}

export function parse(xml: string): OpenSongSong {
  const validation = XMLValidator.validate(xml);
  if (validation !== true)
    throw new Error(`Invalid OpenSong XML: ${validation.err.msg}`);

  const document = parser.parse(xml) as Record<string, unknown>;
  const rootName = Object.keys(document)[0] ?? "";
  if (rootName !== "song")
    throw new Error(`Unexpected root element: ${rootName || "none"}`);
  const root = elementRecord(document.song);
  if (!root) throw new Error("OpenSong root must contain an element");

  const song: OpenSongSong = { lyrics: parseLyrics(textValue(root.lyrics)) };
  for (const element of simpleElements) {
    const value = textValue(root[element]);
    if (value) song[element] = value;
  }

  const capoElement = elementRecord(root.capo);
  const capoText = textValue(root.capo);
  if (capoText) {
    const capo = Number(capoText);
    if (!Number.isFinite(capo))
      throw new Error(`Invalid OpenSong capo value: ${capoText}`);
    song.capo = capo;
  }
  const capoPrint = capoElement?.["@_print"];
  if (capoPrint !== undefined)
    song.capo_print = capoPrint === "true" || capoPrint === true;

  const presentation = textValue(root.presentation)
    .split(whitespacePattern)
    .filter(Boolean);
  if (presentation.length > 0) song.presentation = presentation;

  return song;
}

function columnWidths(
  { chords, lyrics }: OpenSongChordsAndLyrics,
  useExistingWidths: boolean,
): number[] {
  const widths: number[] = [];
  const columnCount = Math.max(
    chords?.length ?? 0,
    ...(lyrics?.map((line) => line.parts.length) ?? [0]),
  );

  for (let index = 0; index < columnCount; index += 1) {
    const chord = chords?.[index];
    let width = chord?.chord ? chord.chord.length + 1 : 0;
    if (useExistingWidths && (chord?.width ?? 0) > 0)
      width = Math.max(width, chord!.width!);
    for (const line of lyrics ?? []) {
      const part = line.parts[index];
      if (part) width = Math.max(width, part.length);
    }
    widths[index] = width;
  }
  return widths;
}

function applyColumnWidth(
  width: number | undefined,
  content = "",
  fillCharacter?: string,
): string {
  if (width && content.length < width) {
    if (!fillCharacter)
      fillCharacter = nonWhitespaceAtEndPattern.test(content) ? "_" : " ";
    content += fillCharacter.repeat(width - content.length);
  }
  return content;
}

function formatLyrics(
  content: OpenSongLyricsLine[],
  useExistingOffsets = true,
): string {
  const lines: string[] = [];
  for (const item of content) {
    if (item.type === "[") {
      lines.push(`[${item.name}]`);
    } else if (item.type === ";") {
      lines.push(`;${item.content}`);
    } else if (item.type === "---" || item.type === "-!!" || item.type === "") {
      lines.push(item.type);
    } else if (item.type === ".") {
      const widths = columnWidths(item, useExistingOffsets);
      if (item.chords)
        lines.push(
          `.${item.chords
            .map(({ chord }, index) =>
              applyColumnWidth(widths[index], chord, " "),
            )
            .join("")}`.trimEnd(),
        );
      for (const line of item.lyrics ?? []) {
        lines.push(
          `${line.verse ?? " "}${line.parts
            .map((part, index) => applyColumnWidth(widths[index], part))
            .join("")}`.replace(trailingOpenSongPaddingPattern, ""),
        );
      }
    }
  }
  return lines.join("\n");
}

export function format(song: OpenSongSong): string {
  const fields: Record<string, unknown> = {};
  for (const element of simpleElements) {
    const value = song[element];
    if (value !== undefined) fields[element] = value;
  }
  if (song.capo !== undefined || song.capo_print !== undefined)
    fields.capo = {
      "#text": song.capo === undefined ? "" : String(song.capo),
      ...(song.capo_print === undefined
        ? {}
        : { "@_print": String(song.capo_print) }),
    };
  if (song.presentation) fields.presentation = song.presentation.join(" ");
  fields.lyrics = formatLyrics(song.lyrics);

  const builder = new XMLBuilder({
    format: true,
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
    suppressBooleanAttributes: false,
    suppressEmptyNode: false,
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build({
    song: fields,
  })}`;
}

interface SongSection {
  name: string;
  lines: OpenSongLyricsLine[];
}

interface ExpandedSongSection extends SongSection {
  verse?: string;
}

function expandedSections(song: OpenSongSong): ExpandedSongSection[] {
  const sections: SongSection[] = [];
  let current: SongSection | undefined;
  for (const line of song.lyrics) {
    if (line.type === "[") {
      current = { name: line.name, lines: [] };
      sections.push(current);
      continue;
    }
    if (!current) {
      current = { name: "", lines: [] };
      sections.push(current);
    }
    current.lines.push(line);
  }

  return sections.flatMap((section) => {
    const verses = [
      ...new Set(
        section.lines.flatMap((line) =>
          line.type === "."
            ? (line.lyrics ?? []).map((verse) => verse.verse)
            : [],
        ),
      ),
    ];
    if (!verses.some((verse) => verse !== undefined)) return [{ ...section }];
    return verses.map((verse) => ({
      name: `${section.name}${verse ?? ""}`,
      verse,
      lines: section.lines.flatMap((line): OpenSongLyricsLine[] => {
        if (line.type !== ".") return [line];
        if (!line.lyrics?.length)
          return line.chords?.some(({ chord }) => chord) ? [line] : [];
        const lyrics = line.lyrics?.filter((item) => item.verse === verse);
        return lyrics?.length ? [{ ...line, lyrics }] : [];
      }),
    }));
  });
}

function sectionType(name: string): string {
  switch (name.charAt(0).toUpperCase()) {
    case "V":
      return "verse";
    case "C":
      return "chorus";
    case "B":
      return "bridge";
    default:
      return "part";
  }
}

const MAX_CHORDPRO_LINES = 10_000;

function chordProLine(
  chords: OpenSongChord[] | undefined,
  parts: string[],
): string {
  const count = Math.max(chords?.length ?? 0, parts.length);
  let result = "";
  for (let index = 0; index < count; index += 1) {
    const chord = chords?.[index]?.chord;
    if (chord) {
      const token =
        chord.startsWith("[") && chord.endsWith("]")
          ? chord.slice(1, -1)
          : chord;
      result += `[${token}]`;
    }
    result += escapeChordProLyrics(parts[index] ?? "", result.length === 0);
  }
  return result;
}

function escapeChordProLyrics(value: string, atLineStart: boolean): string {
  const escaped = removeControlChars(value)
    .replace(/\\/g, "\\\\")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
  return atLineStart ? escaped.replace(/^(\s*)([#{])/, "$1\\$2") : escaped;
}

function chordProChordLine(chords: OpenSongChord[] | undefined): string {
  let result = "";
  let column = 0;
  for (const chord of chords ?? []) {
    if (chord.chord) {
      if (result) {
        const nextColumn = Math.max(column, result.length + 1);
        result += " ".repeat(nextColumn - result.length);
      } else if (column > 0) {
        result = " ".repeat(column);
      }
      result += `[${chord.chord}]`;
    }
    column += chord.width ?? 0;
  }
  return result.trimEnd();
}

function chordProSource(song: OpenSongSong): string {
  const output: string[] = [];
  const append = (line: string) => {
    if (output.length < MAX_CHORDPRO_LINES) output.push(line);
  };
  const metadataFields: Array<[string, string | number | undefined]> = [
    ["title", song.title],
    ["artist", song.author],
    ["key", song.key],
    ["capo", song.capo],
    ["copyright", song.copyright],
    ["ccli", song.ccli],
    ["subtitle", song.aka],
  ];
  for (const [name, value] of metadataFields) {
    if (value === undefined) continue;
    const metadataValue = value.toString().replace(/\s+/g, " ").trim();
    if (metadataValue) append(`{${name}: ${metadataValue}}`);
  }

  const sections = expandedSections(song);
  const byName = new Map<string, ExpandedSongSection>();
  for (const section of sections)
    if (section.name && !byName.has(section.name))
      byName.set(section.name, section);
  const orderedSections = song.presentation
    ? song.presentation.flatMap((name) => {
        const section = byName.get(name);
        return section ? [section] : [];
      })
    : sections;

  for (const section of orderedSections) {
    if (output.length >= MAX_CHORDPRO_LINES) break;
    const hasLabel = Boolean(section.name);
    const type = sectionType(section.name);
    if (hasLabel) append(`{start_of_${type}: ${section.name}}`);
    for (const line of section.lines) {
      if (output.length >= MAX_CHORDPRO_LINES) break;
      if (line.type === ".") {
        const lyricLines = line.lyrics ?? [];
        if (lyricLines.length === 0) {
          const chordLine = chordProChordLine(line.chords);
          if (chordLine) append(chordLine);
        }
        for (const lyrics of lyricLines) {
          if (output.length >= MAX_CHORDPRO_LINES) break;
          if (section.verse !== undefined && lyrics.verse !== section.verse)
            continue;
          append(chordProLine(line.chords, lyrics.parts));
        }
      } else if (line.type === ";") {
        append(`{comment: ${line.content}}`);
      } else if (
        line.type === "" ||
        line.type === "---" ||
        line.type === "-!!"
      ) {
        append("");
      }
    }
    if (hasLabel && output.length < MAX_CHORDPRO_LINES)
      append(`{end_of_${type}}`);
  }
  return output.join("\n");
}

export function toChordPro(song: OpenSongSong): ChordProSong {
  return parseChordPro(chordProSource(song));
}
