import { transposeChord } from "@musicociel/chords";
import type { AccidentalPreference } from "@musicociel/chords";

export interface ChordSegment {
  chord?: string;
  lyrics: string;
}

export interface ChordProLine {
  type: "directive" | "comment" | "empty" | "lyrics";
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
  startLine: number;
  endLine: number;
}

const linePattern = /([^\r\n]*)(\r\n|\n\r|\r|\n|$)/g;
const directivePattern = /^\s*\{\s*([^\s:{}]+)(?:\s*:\s*|\s+)?(.*?)\s*\}\s*$/i;
const chordPattern = /\[([^\]]+)\]/g;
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
  for (const match of raw.matchAll(chordPattern)) {
    const offset = match.index!;
    if (offset > index) {
      segments.push({
        ...(lastChord ? { chord: lastChord } : {}),
        lyrics: raw.slice(index, offset),
      });
    } else if (lastChord) {
      segments.push({ chord: lastChord, lyrics: "" });
    }
    lastChord = match[1]!;
    index = offset + match[0].length;
  }
  if (index < raw.length) {
    segments.push({
      ...(lastChord ? { chord: lastChord } : {}),
      lyrics: raw.slice(index),
    });
  } else if (lastChord) {
    segments.push({ chord: lastChord, lyrics: "" });
  } else if (segments.length === 0) {
    segments.push({ lyrics: raw });
  }
  return { type: "lyrics", raw, ending, segments };
}

export function parse(text: string): ChordProSong {
  const lines: ChordProLine[] = [];
  let match: RegExpExecArray | null;
  linePattern.lastIndex = 0;
  while ((match = linePattern.exec(text)) !== null) {
    if (!match[1] && !match[2]) break;
    lines.push(parseLine(match[1] ?? "", match[2] ?? ""));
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

export function sections(song: ChordProSong): SongSection[] {
  const output: SongSection[] = [];
  let open: { type: string; label?: string; startLine: number } | undefined;
  let paragraphStart: number | undefined;
  let paragraphEnd: number | undefined;
  let paragraphLabel: string | undefined;
  let pendingComment: { line: number; label?: string } | undefined;
  const startPattern = /^(?:start_of_|begin_)([a-z][a-z0-9_]*)(?:\s|$)/i;
  const endPattern = /^(?:end_of_|end_)([a-z][a-z0-9_]*)(?:\s|$)/i;
  const append = (
    type: string,
    startLine: number,
    endLine: number,
    label?: string,
  ) => {
    output.push({
      index: output.length,
      type,
      ...(label ? { label } : {}),
      startLine,
      endLine,
    });
  };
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

  for (let i = 0; i < song.lines.length; i++) {
    const line = song.lines[i]!;
    const name =
      line.type === "directive" && line.name
        ? (sectionShortcuts[line.name] ?? line.name)
        : undefined;
    const args = line.args?.trim() ?? "";
    const start = name ? startPattern.exec(name) : null;
    const end = name ? endPattern.exec(name) : null;

    if (start) {
      if (!open) {
        flushParagraph();
        flushPendingComment();
      } else {
        append(open.type, open.startLine, i - 1, open.label);
      }
      const labelMatch =
        /(?:^|\s)label\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(args);
      const label =
        labelMatch?.[1] ??
        labelMatch?.[2] ??
        labelMatch?.[3] ??
        args.replace(/^\s*label\s*=\s*/, "");
      open = {
        type: start[1]!.replaceAll("_", "-"),
        ...(label ? { label } : {}),
        startLine: i,
      };
      continue;
    }
    if (
      end &&
      open &&
      end[1]!.toLowerCase() === open.type.replaceAll("-", "_")
    ) {
      append(open.type, open.startLine, i, open.label);
      open = undefined;
      continue;
    }
    if (open) continue;

    if (line.type === "empty") {
      flushParagraph();
      flushPendingComment();
      continue;
    }
    if (
      line.type === "directive" &&
      line.name &&
      commentDirectives.has(line.name)
    ) {
      flushParagraph();
      flushPendingComment();
      pendingComment = { line: i, ...(args ? { label: args } : {}) };
      continue;
    }
    if (line.type === "lyrics") {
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
  if (open)
    append(open.type, open.startLine, song.lines.length - 1, open.label);
  flushParagraph();
  flushPendingComment();
  return output;
}

export function sectionLines(
  song: ChordProSong,
  section: SongSection,
): ChordProLine[] {
  return song.lines.slice(section.startLine, section.endLine + 1);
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
      let raw = line.raw.replace(
        chordPattern,
        (_whole, chord: string) =>
          `[${transposeChord(chord, semitones, options)}]`,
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
