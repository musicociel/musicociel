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
const directivePattern = /^\s*\{\s*([^\s:{}]+)(?:\s*:\s*|\s+)?(.*?)\s*\}\s*$/i;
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
const attributesOnlyPattern =
  /^(?:[a-z_][a-z0-9_-]*\s*=\s*(?:"[^"]*"|'[^']*'|\S+)(?:\s+|$))+$/i;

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
  const trimmed = raw.trim();
  const directive = directivePattern.exec(trimmed);
  if (directive)
    return {
      type: "directive",
      raw,
      ending,
      name: directive[1]!.toLowerCase(),
      args: directive[2] ?? "",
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
      const directive = directivePattern.exec(raw.trim());
      const directiveName = directive?.[1]?.toLowerCase();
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
          args: directive![2] ?? "",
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
  const match = directivePattern.exec(name);
  return `${match ? match[1] : name}:${args}`.trim();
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
      const labelMatch =
        /(?:^|\s)label\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(args);
      const directiveLabel =
        labelMatch?.[1] ??
        labelMatch?.[2] ??
        labelMatch?.[3] ??
        (attributesOnlyPattern.test(args)
          ? ""
          : args.replace(/^\s*label\s*=\s*/, ""));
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
      const raw = line.raw.replace(
        /^(\s*\{\s*key\b(?:\s*:\s*|\s+))(.*?)(\s*\}\s*)$/i,
        (_whole, prefix: string, value: string, suffix: string) => {
          const leading = /^\s*/.exec(value)?.[0] ?? "";
          const trailing = /\s*$/.exec(value)?.[0] ?? "";
          return `${prefix}${leading}${transposedKey}${trailing}${suffix}`;
        },
      );
      return { ...line, args: transposedKey, raw };
    }
    if (line.type === "directive" && line.name === "meta") {
      const argsMatch = /^(key\b(?:\s*:\s*|\s+))(.*)$/i.exec(line.args ?? "");
      if (!argsMatch) return line;
      const key = argsMatch[2]!.trim();
      if (!key) return line;
      const transposedKey = transposeChord(key, semitones, options);
      const replaceValue = (value: string) => {
        const leading = /^\s*/.exec(value)?.[0] ?? "";
        const trailing = /\s*$/.exec(value)?.[0] ?? "";
        return `${leading}${transposedKey}${trailing}`;
      };
      const raw = line.raw.replace(
        /^(\s*\{\s*meta\b(?:\s*:\s*|\s+))(\s*key\b(?:\s*:\s*|\s+))(.*?)(\s*\}\s*)$/i,
        (
          _whole,
          prefix: string,
          keyPrefix: string,
          value: string,
          suffix: string,
        ) => `${prefix}${keyPrefix}${replaceValue(value)}${suffix}`,
      );
      return {
        ...line,
        args: `${argsMatch[1]}${replaceValue(argsMatch[2]!)}`,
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
