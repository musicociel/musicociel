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
    ["tempo", song.tempo],
    ["time", song.timesig],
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

export type ConversionWarningCode =
  | "directive"
  | "block"
  | "comment"
  | "chord"
  | "characters"
  | "section"
  | "field"
  | "presentation"
  | "layout";

export interface ConversionWarning {
  code: ConversionWarningCode;
  names: string[];
}

function warningCollector() {
  const found = new Map<ConversionWarningCode, Set<string>>();
  return {
    add(code: ConversionWarningCode, name?: string) {
      const names = found.get(code) ?? new Set<string>();
      if (name) names.add(name);
      found.set(code, names);
    },
    list: (): ConversionWarning[] =>
      [...found].map(([code, names]) => ({ code, names: [...names] })),
  };
}

const directiveAliases: Record<string, string> = {
  t: "title",
  st: "subtitle",
  c: "comment",
  ci: "comment",
  cb: "comment",
  comment_italic: "comment",
  comment_box: "comment",
  sov: "start_of_verse",
  soc: "start_of_chorus",
  sob: "start_of_bridge",
  sop: "start_of_part",
  sot: "start_of_tab",
  sog: "start_of_grid",
  begin_grid: "start_of_grid",
  eov: "end_of_verse",
  eoc: "end_of_chorus",
  eob: "end_of_bridge",
  eop: "end_of_part",
  eot: "end_of_tab",
  eog: "end_of_grid",
  end_grid: "end_of_grid",
};

const metadataElements: Record<string, (typeof simpleElements)[number]> = {
  title: "title",
  artist: "author",
  composer: "author",
  subtitle: "aka",
  key: "key",
  tempo: "tempo",
  time: "timesig",
  ccli: "ccli",
  copyright: "copyright",
};

const sectionPrefixes: Record<string, string> = {
  verse: "V",
  chorus: "C",
  bridge: "B",
  part: "P",
};

const startDirectivePattern = /^(?:start_of|begin_of|begin)_(.+)$/u;
const endDirectivePattern = /^(?:end_of|end)_(.+)$/u;
const sectionLabelPattern = /^\s*label\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/u;
const standardLabelPattern =
  /^(?:(?:verse|chorus|bridge|part)\s*|[vcbp])(\d*)$/iu;

export function fromChordPro(source: string): {
  xml: string;
  warnings: ConversionWarning[];
} {
  const warnings = warningCollector();
  const fields: Partial<Record<(typeof simpleElements)[number], string>> = {};
  const artists: string[] = [];
  const composers: string[] = [];
  const lyrics: OpenSongLyricsLine[] = [];
  let capo: number | undefined;
  let environment: string | undefined;
  let chorus: OpenSongLyricsLine[] = [];
  let headerCount = 0;
  let needsHeader = false;
  let verses = 0;

  const header = (name: string) => {
    lyrics.push({ type: "[", name });
    headerCount += 1;
    needsHeader = false;
  };
  const push = (line: OpenSongLyricsLine) => {
    if (needsHeader && line.type !== "") header("");
    const previous = lyrics.at(-1);
    if (
      line.type === "." &&
      !line.chords &&
      previous?.type === "." &&
      !previous.lyrics?.length
    )
      lyrics.push({ type: "" });
    lyrics.push(line);
    if (environment === "chorus") chorus.push(line);
  };
  const clean = (text: string) => {
    if (/[_|]/u.test(text)) warnings.add("characters");
    return removeControlChars(text);
  };
  const addMetadata = (name: string, value: string) => {
    if (!value) return;
    if (name === "capo" && Number.isFinite(Number(value))) {
      capo = Number(value);
      return;
    }
    const element = metadataElements[name];
    if (name === "artist") artists.push(value);
    else if (name === "composer") composers.push(value);
    else if (element && fields[element] === undefined) fields[element] = value;
    else warnings.add("field", name);
  };

  for (const line of parseChordPro(source.replace(/^\uFEFF/u, "")).lines) {
    if (line.type === "empty") {
      if (lyrics.length && lyrics.at(-1)!.type !== "") push({ type: "" });
      continue;
    }
    if (line.type === "comment") {
      warnings.add("comment");
      continue;
    }
    if (line.type === "raw") {
      push({ type: ";", content: line.raw.trimEnd() });
      continue;
    }
    if (line.type === "directive") {
      const written = line.name ?? "";
      const name = directiveAliases[written] ?? written;
      const args = (line.args ?? "").trim();
      const start = startDirectivePattern.exec(name)?.[1];
      const end = endDirectivePattern.exec(name)?.[1];
      if (start) {
        environment = start;
        const labelMatch = sectionLabelPattern.exec(args);
        const label = (
          labelMatch ? (labelMatch[1] ?? labelMatch[2] ?? labelMatch[3]!) : args
        ).replace(/[[\]]/gu, "");
        const prefix = sectionPrefixes[start];
        if (!prefix) {
          warnings.add("block", start);
          if (label) push({ type: ";", content: label });
          continue;
        }
        const standard = standardLabelPattern.exec(label.trim());
        let sectionName = label.trim();
        if (!sectionName || standard) {
          let number = standard?.[1] ?? "";
          if (start === "verse") {
            verses = number ? Number(number) : verses + 1;
            number = String(verses);
          }
          sectionName = `${prefix}${number}`;
        } else if (sectionType(sectionName) !== start) {
          warnings.add("section", sectionName);
        }
        if (start === "chorus") chorus = [];
        header(sectionName);
      } else if (end) {
        environment = undefined;
        if (sectionPrefixes[end]) needsHeader = headerCount > 0;
      } else if (name === "comment") {
        push({ type: ";", content: args });
      } else if (name === "chorus" && chorus.length) {
        header("C");
        lyrics.push(...chorus);
        needsHeader = true;
      } else if (name === "meta") {
        const meta = /^([^\s:]+)(?:\s*:\s*|\s+)([\s\S]*)$/u.exec(args);
        if (meta) {
          const key = meta[1]!.toLowerCase();
          addMetadata(directiveAliases[key] ?? key, meta[2]!.trim());
        } else warnings.add("directive", written);
      } else if (
        name in metadataElements ||
        name === "capo" ||
        ["album", "year", "lyricist", "duration", "arranger"].includes(name)
      ) {
        addMetadata(name, args);
      } else {
        warnings.add("directive", written);
      }
      continue;
    }
    if (environment && !sectionPrefixes[environment]) {
      push({ type: ";", content: line.raw.trimEnd() });
      continue;
    }
    const segments = line.segments ?? [];
    const chords: OpenSongChord[] = segments.map(({ chord }) => {
      if (!chord) return {};
      if (!/[\s|]/u.test(chord)) return { chord };
      warnings.add("chord", chord);
      return { chord: chord.trim().replace(/[\s|]+/gu, "_") };
    });
    const parts = segments.map((segment) => clean(segment.lyrics));
    const hasChords = chords.some(({ chord }) => chord);
    const hasLyrics = parts.some((part) => part.trim());
    if (!hasChords && !hasLyrics) continue;
    push({
      type: ".",
      ...(hasChords ? { chords } : {}),
      lyrics: hasLyrics
        ? [{ parts: hasChords ? parts : [parts.join("")] }]
        : [],
    });
  }
  while (lyrics.at(-1)?.type === "") lyrics.pop();

  if (artists.length) {
    fields.author = artists.join(", ");
    if (composers.length) warnings.add("field", "composer");
  } else if (composers.length) {
    fields.author = composers.join(", ");
  }
  return {
    xml: format({
      ...fields,
      ...(capo === undefined ? {} : { capo }),
      lyrics,
    }),
    warnings: warnings.list(),
  };
}

export function chordProFromOpenSong(xml: string): {
  source: string;
  warnings: ConversionWarning[];
} {
  const song = parse(xml);
  const warnings = warningCollector();
  for (const element of [
    "hymn_number",
    "user1",
    "user2",
    "user3",
    "key_line",
  ] as const)
    if (song[element]) warnings.add("field", element);
  if (song.presentation) warnings.add("presentation");
  if (song.lyrics.some(({ type }) => type === "---" || type === "-!!"))
    warnings.add("layout");
  return { source: chordProSource(song), warnings: warnings.list() };
}
