import { transposeChord } from "@musicociel/chords";
import type { AccidentalPreference } from "@musicociel/chords";

export interface ChordSegment {
  chord?: string;
  lyrics: string;
}

export interface ChordProLine {
  type: "directive" | "comment" | "empty" | "lyrics" | "raw";
  raw: string;
  ending: string;
  name?: string;
  args?: string;
  segments?: ChordSegment[];
}

export interface ChordProSong {
  source: string;
  lines: ChordProLine[];
}

export interface SongMetadata {
  title?: string;
  subtitle?: string;
  artist?: string;
  key?: string;
  capo?: number;
  tempo?: number;
  [key: string]: string | number | undefined;
}

export interface SongSection {
  index: number;
  type: string;
  label?: string;
  continued?: boolean;
  startLine: number;
  endLine: number;
}

const linePattern = /([^\r\n]*)(\r\n|\n\r|\r|\n|$)/g;
const escapedChordProCharacters = new Set(["\\", "[", "]", "{", "}", "#"]);
const sectionShortcuts: Record<string, string> = {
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
const commentDirectives = new Set([
  "comment",
  "c",
  "ci",
  "cb",
  "comment_italic",
  "comment_box",
]);
const startPattern = /^(?:start_of_|begin_)([a-z][a-z0-9_]*)(?:\s|$)/i;
const endPattern = /^(?:end_of_|end_)([a-z][a-z0-9_]*)(?:\s|$)/i;
const delegatedEnvironments = new Set(["abc", "svg", "ly", "textblock"]);
const nonSplittableSections = new Set([
  "grid",
  "tab",
  ...delegatedEnvironments,
]);

interface ParsedDirective {
  name: string;
  rawName: string;
  args: string;
  valueStart: number;
  valueEnd: number;
  hasSeparator: boolean;
}

function isWhitespace(character: string | undefined): boolean {
  return character !== undefined && character.trim() === "";
}

function skipWhitespace(text: string, index: number): number {
  let cursor = index;
  while (isWhitespace(text[cursor])) cursor += 1;
  return cursor;
}

function readSeparator(
  text: string,
  index: number,
): { end: number; present: boolean } {
  let cursor = skipWhitespace(text, index);
  if (text[cursor] === ":") {
    cursor = skipWhitespace(text, cursor + 1);
    return { end: cursor, present: true };
  }
  if (cursor > index) return { end: cursor, present: true };
  return { end: index, present: false };
}

function parseDirective(text: string): ParsedDirective | undefined {
  let cursor = skipWhitespace(text, 0);
  if (text[cursor] !== "{") return undefined;
  cursor = skipWhitespace(text, cursor + 1);
  const nameStart = cursor;
  while (
    cursor < text.length &&
    !isWhitespace(text[cursor]) &&
    text[cursor] !== ":" &&
    text[cursor] !== "{" &&
    text[cursor] !== "}"
  )
    cursor += 1;
  if (cursor === nameStart) return undefined;
  const name = text.slice(nameStart, cursor).toLowerCase();
  const separator = readSeparator(text, cursor);
  const valueStart = separator.end;

  let end = text.length;
  while (end > 0 && isWhitespace(text[end - 1])) end -= 1;
  if (end === 0 || text[end - 1] !== "}") return undefined;
  const closeIndex = end - 1;
  if (closeIndex < valueStart) return undefined;
  let valueEnd = closeIndex;
  while (valueEnd > valueStart && isWhitespace(text[valueEnd - 1]))
    valueEnd -= 1;

  return {
    name,
    rawName: text.slice(nameStart, cursor),
    args: text.slice(valueStart, valueEnd),
    valueStart,
    valueEnd,
    hasSeparator: separator.present,
  };
}

function isRegexWordCharacter(character: string | undefined): boolean {
  if (!character) return false;
  const code = character.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    character === "_"
  );
}

function readKeyValueStart(
  text: string,
  start: number,
  key: string,
  allowLeadingWhitespace: boolean,
): number | undefined {
  const keyStart = allowLeadingWhitespace ? skipWhitespace(text, start) : start;
  if (text.slice(keyStart, keyStart + key.length).toLowerCase() !== key)
    return undefined;
  const separator = readSeparator(text, keyStart + key.length);
  if (isRegexWordCharacter(text[keyStart + key.length]) || !separator.present)
    return undefined;
  return separator.end;
}

function replaceValuePreservingEdges(
  value: string,
  replacement: string,
): string {
  let start = 0;
  while (isWhitespace(value[start])) start += 1;
  let end = value.length;
  while (end > start && isWhitespace(value[end - 1])) end -= 1;
  return `${value.slice(0, start)}${replacement}${value.slice(end)}`;
}

function isAsciiLetter(character: string | undefined): boolean {
  if (!character) return false;
  const code = character.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(character: string | undefined): boolean {
  if (!character) return false;
  const code = character.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isAttributeKeyStart(character: string | undefined): boolean {
  return isAsciiLetter(character) || character === "_";
}

function isAttributeKeyPart(character: string | undefined): boolean {
  return (
    isAsciiLetter(character) ||
    isAsciiDigit(character) ||
    character === "_" ||
    character === "-"
  );
}

function isAttributesOnly(value: string): boolean {
  let index = 0;
  let count = 0;
  while (index < value.length) {
    if (!isAttributeKeyStart(value[index])) return false;
    index += 1;
    while (isAttributeKeyPart(value[index])) index += 1;
    index = skipWhitespace(value, index);
    if (value[index] !== "=") return false;
    index = skipWhitespace(value, index + 1);
    if (index >= value.length) return false;

    const quote = value[index];
    if (quote === '"' || quote === "'") {
      const end = value.indexOf(quote, index + 1);
      if (
        end >= 0 &&
        (end + 1 === value.length || isWhitespace(value[end + 1]))
      ) {
        index = end + 1;
      } else {
        while (index < value.length && !isWhitespace(value[index])) index += 1;
      }
    } else {
      const valueStart = index;
      while (index < value.length && !isWhitespace(value[index])) index += 1;
      if (index === valueStart) return false;
    }
    if (index < value.length && !isWhitespace(value[index])) return false;
    index = skipWhitespace(value, index);
    count += 1;
  }
  return count > 0;
}

function extractLabelValue(text: string): string | undefined {
  for (let index = 0; index < text.length; index += 1) {
    if (index > 0 && !isWhitespace(text[index - 1])) continue;
    if (!text.startsWith("label", index)) continue;
    let cursor = skipWhitespace(text, index + "label".length);
    if (text[cursor] !== "=") continue;
    cursor = skipWhitespace(text, cursor + 1);
    if (cursor >= text.length) continue;
    const quote = text[cursor];
    if (quote === '"' || quote === "'") {
      const end = text.indexOf(quote, cursor + 1);
      if (end >= 0) return text.slice(cursor + 1, end);
    }
    const valueStart = cursor;
    while (cursor < text.length && !isWhitespace(text[cursor])) cursor += 1;
    if (cursor > valueStart) return text.slice(valueStart, cursor);
  }
  return undefined;
}

function stripLeadingLabelAssignment(value: string): string {
  if (!value.startsWith("label")) return value;
  let cursor = skipWhitespace(value, "label".length);
  if (value[cursor] !== "=") return value;
  cursor = skipWhitespace(value, cursor + 1);
  return value.slice(cursor);
}

function rewriteParsedDirectiveValue(
  raw: string,
  valueStart: number,
  valueEnd: number,
  replacement: string,
): string {
  const value = raw.slice(valueStart, valueEnd);
  return `${raw.slice(0, valueStart)}${replaceValuePreservingEdges(
    value,
    replacement,
  )}${raw.slice(valueEnd)}`;
}

function sectionDirectiveName(line: ChordProLine): string | undefined {
  return line.type === "directive" && line.name
    ? (sectionShortcuts[line.name] ?? line.name)
    : undefined;
}

function isSectionStart(line: ChordProLine | undefined): boolean {
  const name = line && sectionDirectiveName(line);
  return Boolean(name && startPattern.test(name));
}

function leadingHeaderCommentLines(song: ChordProSong): Set<number> {
  const headerLines = new Set<number>();
  for (let i = 0; i < song.lines.length; i++) {
    const line = song.lines[i]!;
    if (line.type === "lyrics" || isSectionStart(line)) break;
    if (
      line.type !== "directive" ||
      !line.name ||
      !commentDirectives.has(line.name)
    )
      continue;

    let next = i + 1;
    while (song.lines[next]?.type === "empty") next += 1;
    if (
      !isSectionStart(song.lines[next]) &&
      !(next === i + 1 && song.lines[next]?.type === "lyrics")
    )
      headerLines.add(i);
  }
  return headerLines;
}

export function headerComments(song: ChordProSong): string[] {
  return [...leadingHeaderCommentLines(song)]
    .map((index) => song.lines[index]?.args?.trim() ?? "")
    .filter(Boolean);
}

function isEscapedChordProCharacter(
  value: string | undefined,
): value is string {
  return value !== undefined && escapedChordProCharacters.has(value);
}

function unescapeChordProText(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    const next = value[index + 1];
    if (character === "\\" && isEscapedChordProCharacter(next)) {
      output += next;
      index += 1;
    } else {
      output += character;
    }
  }
  return output;
}

interface ChordToken {
  start: number;
  end: number;
  chord: string;
}

function scanChordProLine(raw: string): ChordToken[] {
  const chords: ChordToken[] = [];
  let openBracket: number | undefined;
  let index = 0;
  while (index < raw.length) {
    if (raw[index] === "\\" && isEscapedChordProCharacter(raw[index + 1])) {
      index += 2;
      continue;
    }
    if (raw[index] === "[" && openBracket === undefined) {
      openBracket = index;
    } else if (raw[index] === "]" && openBracket !== undefined) {
      if (index > openBracket + 1) {
        const start = openBracket;
        const end = index;
        chords.push({
          start,
          end: end + 1,
          chord: unescapeChordProText(raw.slice(start + 1, end)),
        });
      }
      openBracket = undefined;
    }
    index += 1;
  }
  return chords;
}

function rewriteChordProLine(
  raw: string,
  rewrite: (chord: string) => string,
): string {
  const chords = scanChordProLine(raw);
  if (chords.length === 0) return raw;
  let output = "";
  let index = 0;
  for (const chord of chords) {
    output += raw.slice(index, chord.start);
    output += `[${escapeChordProChord(rewrite(chord.chord))}]`;
    index = chord.end;
  }
  return output + raw.slice(index);
}

function escapeChordProChord(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

function parseLine(raw: string, ending: string): ChordProLine {
  const directive = parseDirective(raw.trim());
  if (directive)
    return {
      type: "directive",
      raw,
      ending,
      name: directive.name,
      args: directive.args,
    };
  if (raw.startsWith("#")) return { type: "comment", raw, ending };
  if (!raw.trim()) return { type: "empty", raw, ending };
  const segments: ChordSegment[] = [];
  let index = 0;
  let lastChord: string | undefined;
  for (const match of scanChordProLine(raw)) {
    const offset = match.start;
    if (offset > index) {
      segments.push({
        ...(lastChord ? { chord: lastChord } : {}),
        lyrics: unescapeChordProText(raw.slice(index, offset)),
      });
    } else if (lastChord) {
      segments.push({ chord: lastChord, lyrics: "" });
    }
    lastChord = match.chord;
    index = match.end;
  }
  if (index < raw.length) {
    segments.push({
      ...(lastChord ? { chord: lastChord } : {}),
      lyrics: unescapeChordProText(raw.slice(index)),
    });
  } else if (lastChord) {
    segments.push({ chord: lastChord, lyrics: "" });
  } else if (segments.length === 0) {
    segments.push({ lyrics: unescapeChordProText(raw) });
  }
  return { type: "lyrics", raw, ending, segments };
}

export function parse(text: string): ChordProSong {
  const lines: ChordProLine[] = [];
  let match: RegExpExecArray | null;
  let activeDelegated: string | undefined;
  linePattern.lastIndex = 0;
  while ((match = linePattern.exec(text)) !== null) {
    if (!match[1] && !match[2]) break;
    const raw = match[1] ?? "";
    const ending = match[2] ?? "";
    if (activeDelegated) {
      const directive = parseDirective(raw.trim());
      const directiveName = directive?.name;
      const canonical = directiveName
        ? (sectionShortcuts[directiveName] ?? directiveName)
        : undefined;
      const endMatch = canonical ? endPattern.exec(canonical) : null;
      if (
        directiveName &&
        endMatch &&
        endMatch[1]!.toLowerCase() === activeDelegated
      ) {
        activeDelegated = undefined;
        lines.push({
          type: "directive",
          raw,
          ending,
          name: directiveName,
          args: directive?.args ?? "",
        });
      } else {
        lines.push({
          type: raw.trim() ? "raw" : "empty",
          raw,
          ending,
        });
      }
    } else {
      const parsed = parseLine(raw, ending);
      lines.push(parsed);
      const canonical = sectionDirectiveName(parsed);
      const startMatch = canonical ? startPattern.exec(canonical) : null;
      const env = startMatch?.[1]?.toLowerCase();
      if (env && delegatedEnvironments.has(env)) activeDelegated = env;
    }
    if (match[0] === "") break;
  }
  return { source: text, lines };
}

export function format(song: ChordProSong): string {
  return song.lines.map((line) => `${line.raw}${line.ending}`).join("");
}

function directiveLine(name: string, args: string): string {
  const parsed = parseDirective(name);
  return `${parsed?.rawName ?? name}:${args}`.trim();
}

export function metadata(song: ChordProSong): SongMetadata {
  const result: SongMetadata = {};
  const aliases: Record<string, string> = {
    t: "title",
    st: "subtitle",
    subtitle: "subtitle",
    title: "title",
    artist: "artist",
    key: "key",
    capo: "capo",
    tempo: "tempo",
  };
  for (const line of song.lines) {
    if (line.type !== "directive" || !line.name) continue;
    let key = aliases[line.name] ?? line.name;
    let rawValue = line.args ?? "";
    if (line.name === "meta") {
      const match = /^(\S+?)(?:\s*:\s*|\s+)([\s\S]*)$/.exec(rawValue.trim());
      if (!match) continue;
      const metaName = match[1]!.replace(/:$/, "");
      key = aliases[metaName.toLowerCase()] ?? metaName;
      rawValue = match[2]!;
    }
    if (
      /^(?:start_of_|end_of_|begin_|end_)/.test(key) ||
      commentDirectives.has(line.name)
    )
      continue;
    const value: string | number =
      key === "capo" || key === "tempo" ? Number(rawValue) : rawValue;
    if (typeof value === "string" || Number.isFinite(value))
      result[key] = value;
  }
  return result;
}

function extractSections(song: ChordProSong): SongSection[] {
  const output: SongSection[] = [];
  const headerCommentLines = leadingHeaderCommentLines(song);
  type CommentGroup = {
    startLine: number;
    endLine: number;
    label?: string;
  };
  let open:
    | {
        type: string;
        blockLabel?: string;
        blockStartLine: number;
        carryStartLine: number;
        segmentHasLyrics: boolean;
        segmentCommentStart?: number;
        segmentCommentLabels: string[];
        hasEmitted: boolean;
        pendingComments: CommentGroup[];
      }
    | undefined;
  let paragraphStart: number | undefined;
  let paragraphEnd: number | undefined;
  let paragraphLabel: string | undefined;
  let pendingComment:
    { line: number; label?: string; separatedByEmpty: boolean } | undefined;
  const append = (
    type: string,
    startLine: number,
    endLine: number,
    label?: string,
    continued = false,
  ) => {
    output.push({
      index: output.length,
      type,
      ...(label ? { label } : {}),
      ...(continued ? { continued: true } : {}),
      startLine,
      endLine,
    });
  };
  const commentLabel = (labels: string[]) => labels.join(" · ") || undefined;
  const flushParagraph = () => {
    if (paragraphStart === undefined || paragraphEnd === undefined) return;
    append("paragraph", paragraphStart, paragraphEnd, paragraphLabel);
    paragraphStart = undefined;
    paragraphEnd = undefined;
    paragraphLabel = undefined;
  };
  const flushPendingComment = () => {
    if (!pendingComment) return;
    append(
      "comment",
      pendingComment.line,
      pendingComment.line,
      pendingComment.label,
    );
    pendingComment = undefined;
  };
  const flushOpenSegment = (endLine: number): boolean => {
    if (!open) return false;
    const segmentComments: CommentGroup[] = [];
    if (open.segmentCommentStart !== undefined) {
      const label = commentLabel(open.segmentCommentLabels);
      segmentComments.push({
        startLine: open.segmentCommentStart,
        endLine,
        ...(label ? { label } : {}),
      });
    }
    if (open.segmentHasLyrics) {
      const comments = [...open.pendingComments, ...segmentComments];
      if (!open.hasEmitted) {
        append(
          open.type,
          open.blockStartLine,
          endLine,
          open.blockLabel ?? comments.at(-1)?.label,
        );
      } else {
        for (const comment of comments.slice(0, -1))
          append(
            open.type,
            comment.startLine,
            comment.endLine,
            comment.label,
            true,
          );
        const labelComment = comments.at(-1);
        append(
          open.type,
          labelComment?.startLine ?? open.carryStartLine,
          endLine,
          labelComment?.label,
          true,
        );
      }
      open.hasEmitted = true;
      open.carryStartLine = endLine + 1;
      open.pendingComments = [];
      open.segmentHasLyrics = false;
      delete open.segmentCommentStart;
      open.segmentCommentLabels = [];
      return true;
    }
    open.pendingComments.push(...segmentComments);
    open.segmentHasLyrics = false;
    delete open.segmentCommentStart;
    open.segmentCommentLabels = [];
    return false;
  };
  const flushOpenComments = () => {
    if (!open) return;
    for (const comment of open.pendingComments)
      append(
        open.type,
        comment.startLine,
        comment.endLine,
        comment.label,
        true,
      );
    open.pendingComments = [];
  };
  const closeOpen = (
    endLine: number,
    reason: "start" | "end" | "eof",
    nextStartHasLabel = false,
    closingLine?: number,
  ): string | undefined => {
    if (!open) return undefined;
    flushOpenSegment(endLine);
    let nextLabel: string | undefined;
    if (!open.hasEmitted) {
      append(
        open.type,
        open.blockStartLine,
        closingLine ?? endLine,
        open.blockLabel ?? open.pendingComments.at(-1)?.label,
      );
    } else if (reason === "start") {
      const lastComment = open.pendingComments.at(-1);
      const transfer =
        !nextStartHasLabel && lastComment?.label ? lastComment : undefined;
      const emitCount = transfer
        ? open.pendingComments.length - 1
        : nextStartHasLabel && lastComment?.label
          ? open.pendingComments.length - 1
          : open.pendingComments.length;
      for (const comment of open.pendingComments.slice(0, emitCount))
        append(
          open.type,
          comment.startLine,
          comment.endLine,
          comment.label,
          true,
        );
      nextLabel = transfer?.label;
    } else {
      const hadPendingComments = open.pendingComments.length > 0;
      flushOpenComments();
      if (
        reason === "end" &&
        !hadPendingComments &&
        output.length > 0 &&
        open.hasEmitted
      )
        output[output.length - 1]!.endLine = closingLine ?? endLine;
    }
    open = undefined;
    return nextLabel;
  };

  for (let i = 0; i < song.lines.length; i++) {
    const line = song.lines[i]!;
    const name = sectionDirectiveName(line);
    const args = line.args?.trim() ?? "";
    const start = name ? startPattern.exec(name) : null;
    const end = name ? endPattern.exec(name) : null;

    if (start) {
      const directiveLabel =
        extractLabelValue(args) ??
        (isAttributesOnly(args) ? "" : stripLeadingLabelAssignment(args));
      const trailingLabel = closeOpen(i - 1, "start", Boolean(directiveLabel));
      flushParagraph();
      const label = directiveLabel || trailingLabel || pendingComment?.label;
      pendingComment = undefined;
      open = {
        type: start[1]!.replaceAll("_", "-"),
        ...(label ? { blockLabel: label } : {}),
        blockStartLine: i,
        carryStartLine: i,
        segmentHasLyrics: false,
        segmentCommentLabels: [],
        hasEmitted: false,
        pendingComments: [],
      };
      continue;
    }
    if (open) {
      if (end && end[1]!.toLowerCase() === open.type.replaceAll("-", "_")) {
        closeOpen(i - 1, "end", false, i);
        continue;
      }
      if (line.type === "empty" && nonSplittableSections.has(open.type))
        continue;
      if (line.type === "empty" && !nonSplittableSections.has(open.type)) {
        if (flushOpenSegment(i - 1)) open.carryStartLine = i + 1;
        continue;
      }
      const isCommentDirective =
        line.type === "directive" &&
        line.name !== undefined &&
        commentDirectives.has(line.name);
      if (
        open.hasEmitted &&
        !open.segmentHasLyrics &&
        (open.pendingComments.length > 0 ||
          open.segmentCommentStart !== undefined) &&
        line.type !== "lyrics" &&
        !isCommentDirective &&
        !(line.type === "comment" && open.segmentCommentStart !== undefined)
      ) {
        flushOpenSegment(i - 1);
        flushOpenComments();
        open.carryStartLine = i;
      }
      if (isCommentDirective && !open.segmentHasLyrics) {
        open.segmentCommentStart ??= i;
        if (args) open.segmentCommentLabels.push(args);
      }
      if (line.type === "lyrics") open.segmentHasLyrics = true;
      continue;
    }

    if (line.type === "empty") {
      flushParagraph();
      if (pendingComment) pendingComment.separatedByEmpty = true;
      continue;
    }
    if (headerCommentLines.has(i)) continue;
    if (
      line.type === "directive" &&
      line.name &&
      commentDirectives.has(line.name)
    ) {
      flushParagraph();
      flushPendingComment();
      pendingComment = {
        line: i,
        ...(args ? { label: args } : {}),
        separatedByEmpty: false,
      };
      continue;
    }
    if (line.type === "lyrics") {
      if (pendingComment?.separatedByEmpty) flushPendingComment();
      if (paragraphStart === undefined) {
        paragraphStart = pendingComment?.line ?? i;
        paragraphLabel = pendingComment?.label;
        pendingComment = undefined;
      }
      paragraphEnd = i;
      continue;
    }
    flushPendingComment();
  }
  if (open) closeOpen(song.lines.length - 1, "eof");
  flushParagraph();
  flushPendingComment();
  return output;
}

export function balancedChunks(count: number, parts: number): number[] {
  if (
    !Number.isInteger(count) ||
    count <= 0 ||
    !Number.isInteger(parts) ||
    parts <= 0
  )
    return [];
  const chunkCount = Math.min(count, parts);
  const base = Math.floor(count / chunkCount);
  const remainder = count % chunkCount;
  return Array.from(
    { length: chunkCount },
    (_, index) => base + (index < remainder ? 1 : 0),
  );
}

export function sections(
  song: ChordProSong,
  options: { maxLines?: number } = {},
): SongSection[] {
  const extracted = extractSections(song);
  const configuredMaxLines = options.maxLines;
  if (
    configuredMaxLines === undefined ||
    configuredMaxLines <= 0 ||
    !Number.isFinite(configuredMaxLines)
  )
    return extracted;
  const maxLines = Math.floor(configuredMaxLines);
  if (maxLines <= 0) return extracted;

  const output: SongSection[] = [];
  for (const section of extracted) {
    const lyricLines: number[] = [];
    if (!nonSplittableSections.has(section.type)) {
      for (
        let lineIndex = section.startLine;
        lineIndex <= section.endLine;
        lineIndex += 1
      ) {
        const line = song.lines[lineIndex];
        if (
          line?.type === "lyrics" &&
          line.segments?.some((segment) => segment.lyrics.trim())
        )
          lyricLines.push(lineIndex);
      }
    }
    if (lyricLines.length <= maxLines) {
      output.push({ ...section, index: output.length });
      continue;
    }

    const chunkSizes = balancedChunks(
      lyricLines.length,
      Math.ceil(lyricLines.length / maxLines),
    );
    const { label, continued, ...baseSection } = section;
    let lyricOffset = 0;
    let startLine = section.startLine;
    for (const [partIndex, chunkSize] of chunkSizes.entries()) {
      const lastPart = partIndex === chunkSizes.length - 1;
      const endLine = lastPart
        ? section.endLine
        : lyricLines[lyricOffset + chunkSize - 1]!;
      output.push({
        ...baseSection,
        index: output.length,
        ...(partIndex === 0 && label ? { label } : {}),
        ...(partIndex > 0 || continued ? { continued: true } : {}),
        startLine,
        endLine,
      });
      startLine = endLine + 1;
      lyricOffset += chunkSize;
    }
  }
  return output;
}

export function sectionLines(
  song: ChordProSong,
  section: SongSection,
): ChordProLine[] {
  return song.lines.slice(section.startLine, section.endLine + 1);
}

export function sectionRawContent(
  song: ChordProSong,
  section: SongSection,
): string {
  const lines = sectionLines(song, section);
  let start = 0;
  let end = lines.length;
  if (start < end && isSectionStart(lines[start])) start += 1;
  if (end > start) {
    const lastName = sectionDirectiveName(lines[end - 1]!);
    if (lastName && endPattern.test(lastName)) end -= 1;
  }
  return lines
    .slice(start, end)
    .map((line) => line.raw)
    .join("\n");
}

export function transposeGridLine(
  raw: string,
  transposeToken: (token: string) => string,
): string {
  const transposeRange = (line: string) => {
    let depth = 0;
    let token = "";
    let result = "";
    const flush = () => {
      if (!token) return;
      result += transposeToken(token);
      token = "";
    };
    for (const character of line) {
      if (
        depth === 0 &&
        (/\s/u.test(character) || character === "|" || character === ":")
      ) {
        flush();
        result += character;
      } else {
        token += character;
        if (character === "(") depth += 1;
        else if (character === ")" && depth > 0) depth -= 1;
      }
    }
    flush();
    return result;
  };
  const firstBarline = raw.indexOf("|");
  if (firstBarline === -1) return transposeRange(raw);
  const lastBarline = raw.lastIndexOf("|");
  return (
    raw.slice(0, firstBarline) +
    transposeRange(raw.slice(firstBarline, lastBarline + 1)) +
    raw.slice(lastBarline + 1)
  );
}

export function transpose(
  song: ChordProSong,
  semitones: number,
  options: { key?: string; preference?: AccidentalPreference } = {},
): ChordProSong {
  let inGrid = false;
  const transformed = song.lines.map((line) => {
    const directive =
      line.type === "directive" && line.name
        ? (sectionShortcuts[line.name] ?? line.name)
        : undefined;
    if (directive === "start_of_grid") inGrid = true;
    if (directive === "end_of_grid") inGrid = false;
    if (line.type === "lyrics") {
      let raw = rewriteChordProLine(line.raw, (chord) =>
        transposeChord(chord, semitones, options),
      );
      if (inGrid)
        raw = transposeGridLine(raw, (token) =>
          transposeChord(token, semitones, options),
        );
      return parseLine(raw, line.ending);
    }
    if (line.type === "directive" && line.name === "key") {
      const key = (line.args ?? "").trim();
      if (!key) return line;
      const transposedKey = transposeChord(key, semitones, options);
      const parsed = parseDirective(line.raw);
      const raw =
        parsed?.name === "key" && parsed.hasSeparator
          ? rewriteParsedDirectiveValue(
              line.raw,
              parsed.valueStart,
              parsed.valueEnd,
              transposedKey,
            )
          : line.raw;
      return { ...line, args: transposedKey, raw };
    }
    if (line.type === "directive" && line.name === "meta") {
      const args = line.args ?? "";
      const argsValueStart = readKeyValueStart(args, 0, "key", false);
      if (argsValueStart === undefined) return line;
      const key = args.slice(argsValueStart).trim();
      if (!key) return line;
      const transposedKey = transposeChord(key, semitones, options);
      const parsed = parseDirective(line.raw);
      let raw = line.raw;
      if (parsed?.name === "meta" && parsed.hasSeparator) {
        const rawValueStart = readKeyValueStart(
          line.raw,
          parsed.valueStart,
          "key",
          true,
        );
        if (rawValueStart !== undefined)
          raw = rewriteParsedDirectiveValue(
            line.raw,
            rawValueStart,
            parsed.valueEnd,
            transposedKey,
          );
      }
      return {
        ...line,
        args: `${args.slice(0, argsValueStart)}${replaceValuePreservingEdges(
          args.slice(argsValueStart),
          transposedKey,
        )}`,
        raw,
      };
    }
    return line;
  });
  const result = transformed
    .map((line) => `${line.raw}${line.ending}`)
    .join("");
  return { source: result, lines: transformed };
}

export function getDirectiveValue(line: ChordProLine): string | undefined {
  if (line.type !== "directive") return undefined;
  return directiveLine(line.name ?? "", line.args ?? "");
}
