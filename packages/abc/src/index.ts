import { validChordName } from "@musicociel/chords";

function annotatedChordName(value: string): string | undefined {
  const unpositioned = value.trim().replace(/^[\^_<>@]/u, "");
  for (const part of unpositioned.split("\\n")) {
    const chord = validChordName(part);
    if (chord) return chord;
  }
  return undefined;
}

export interface AbcMetadata {
  title?: string;
  artist?: string;
  key?: string;
  tempo?: string;
}

function normalizeLineEndings(source: string): string {
  return source.replace(/\r\n|\r/g, "\n");
}

function headerValue(line: string): string {
  return stripAbcComment(line.slice(2)).replaceAll("\\%", "%").trim();
}

function parseTempo(value: string): string | undefined {
  const explicit = /=\s*(\d+(?:\.\d+)?)/u.exec(value)?.[1];
  const fallback = /\d+(?:\.\d+)?/u.exec(value)?.[0];
  return explicit ?? fallback;
}

function parseKey(value: string): string | undefined {
  const match = /^([A-G])([#♯]|b|♭)?([A-Za-z]*)/u.exec(value.trim());
  if (!match) return undefined;
  const accidental =
    match[2] === "♯" ? "#" : match[2] === "♭" ? "b" : (match[2] ?? "");
  const minor = /^(?:m|min|minor)$/iu.test(match[3] ?? "");
  return `${match[1]}${accidental}${minor ? "m" : ""}`;
}

export function abcMetadata(source: string): AbcMetadata {
  const metadata: AbcMetadata = {};
  for (const line of normalizeLineEndings(source).split("\n")) {
    const trimmed = line.trim();
    const field = /^([TCKQ]):/u.exec(trimmed)?.[1];
    if (!field) continue;
    const value = headerValue(trimmed);
    if (!value) continue;
    if (field === "T" && metadata.title === undefined) metadata.title = value;
    if (field === "C" && metadata.artist === undefined) metadata.artist = value;
    if (field === "K" && metadata.key === undefined) {
      const key = parseKey(value);
      if (key) metadata.key = key;
    }
    if (field === "Q" && metadata.tempo === undefined) {
      const tempo = parseTempo(value);
      if (tempo) metadata.tempo = tempo;
    }
  }
  return metadata;
}

/**
 * Counts the greatest number of simultaneous voices used by any tune in an
 * ABC document. Header-only voice declarations do not count until the voice
 * is selected in the music body; unmarked music is one implicit voice.
 */
export function countAbcVoices(source: string): number | undefined {
  let maximum = 0;
  let voices = new Set<string>();
  let inBody = false;
  let voiceSelected = false;
  let implicitVoice = false;

  function finishTune() {
    maximum = Math.max(maximum, voices.size + (implicitVoice ? 1 : 0));
    voices = new Set();
    inBody = false;
    voiceSelected = false;
    implicitVoice = false;
  }

  for (const rawLine of normalizeLineEndings(source).split("\n")) {
    const trimmed = rawLine.trim();
    if (/^X:/u.test(trimmed)) {
      finishTune();
      continue;
    }
    if (!inBody) {
      if (/^K:/u.test(trimmed)) inBody = true;
      continue;
    }
    if (!trimmed || trimmed.startsWith("%")) continue;

    const voiceLine = /^V:\s*([^\s]+)/u.exec(trimmed);
    if (voiceLine) {
      voices.add(voiceLine[1]!);
      voiceSelected = true;
      continue;
    }
    if (/^%%/u.test(trimmed) || abcHeaderLinePattern.test(trimmed)) continue;

    const music = stripAbcComment(rawLine);
    const inlineVoices = [...music.matchAll(/\[V:\s*([^\s\]]+)\]/gu)];
    const firstInline = inlineVoices[0];
    const beforeInline = firstInline
      ? music.slice(0, firstInline.index)
      : music;
    if (!voiceSelected && beforeInline.trim()) implicitVoice = true;
    for (const match of inlineVoices) voices.add(match[1]!);
    if (inlineVoices.length) voiceSelected = true;
  }
  finishTune();
  return maximum > 0 ? maximum : undefined;
}

const abcHeaderLinePattern = /^[A-Za-z]:/;

function stripAbcComment(line: string): string {
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === "\\" && index + 1 < line.length) {
      index += 1;
      continue;
    }
    if (line[index] === "%") return line.slice(0, index);
  }
  return line;
}

function cleanAbcAlignedLyrics(text: string): string {
  const normalized = text.replaceAll("\\%", "%").replaceAll("~", " ");
  const events = Array.from({ length: normalized.length + 1 }, () => ({
    bar: 0,
    startChar: 0,
    endChar: 0,
  }));
  return parseLyricTokens(normalized, events)
    .map((token) => `${token.text}${token.trailingSpace ? " " : ""}`)
    .join("")
    .replace(/\s+/gu, " ")
    .trim();
}

export function extractAbcLyrics(abcSource: string): string[] {
  const rawLines = normalizeLineEndings(abcSource).split("\n");
  const verseGroups: string[][] = [];
  const endLyrics: string[] = [];
  let verseIndex = 0;
  let pendingAligned: string | undefined;

  const flushAligned = () => {
    if (pendingAligned === undefined) return;
    const cleaned = cleanAbcAlignedLyrics(pendingAligned);
    pendingAligned = undefined;
    if (cleaned) {
      const group = (verseGroups[verseIndex] ??= []);
      group.push(cleaned);
    }
    verseIndex += 1;
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (pendingAligned !== undefined) {
      const body = stripAbcComment(trimmed);
      if (body.endsWith("\\")) {
        pendingAligned += ` ${body.slice(0, -1)}`;
        continue;
      }
      pendingAligned += ` ${body}`;
      flushAligned();
      continue;
    }

    if (/^w:/u.test(trimmed)) {
      const body = stripAbcComment(trimmed.slice(2));
      if (body.endsWith("\\")) {
        pendingAligned = body.slice(0, -1);
      } else {
        pendingAligned = body;
        flushAligned();
      }
      continue;
    }

    if (/^W:/u.test(trimmed)) {
      const body = stripAbcComment(trimmed.slice(2))
        .replaceAll("\\%", "%")
        .trim();
      if (body) endLyrics.push(body);
      continue;
    }

    if (!trimmed || trimmed.startsWith("%")) continue;
    if (abcHeaderLinePattern.test(trimmed)) continue;
    verseIndex = 0;
  }

  flushAligned();
  return [...verseGroups.flat(), ...endLyrics];
}

export interface AbcLeadsheetPlaybackToken {
  text: string;
  startChar: number;
  endChar: number;
  tuneIndex: number;
}

export interface AbcLeadsheetSegment {
  chord?: string;
  lyrics: string;
  playbackTokens?: AbcLeadsheetPlaybackToken[];
}

export type AbcLeadsheetAnchor =
  | {
      kind: "music";
      tuneIndex: number;
      startChar: number;
      endChar: number;
      firstEventIndex: number;
      lastEventIndex: number;
      lyricIndex?: number;
    }
  | {
      kind: "endWords";
      tuneIndex: number;
      endWordIndex: number;
      startChar: number;
      endChar: number;
    };

export interface AbcLeadsheetLine {
  segments: AbcLeadsheetSegment[];
  empty?: boolean;
  voice?: string;
  anchor?: AbcLeadsheetAnchor;
}

interface AbcMusicEvent {
  bar: number;
  chord?: string;
  rest?: boolean;
  startChar: number;
  endChar: number;
}

function scanMusicEvents(line: string, positionOffset = 0): AbcMusicEvent[] {
  const events: AbcMusicEvent[] = [];
  let bar = 0;
  let pendingChord: string | undefined;
  let index = 0;

  const pushEvent = (rest = false, start = index, end = index) => {
    events.push({
      bar,
      startChar: start + positionOffset,
      endChar: end + positionOffset,
      ...(pendingChord ? { chord: pendingChord } : {}),
      ...(rest ? { rest } : {}),
    });
    pendingChord = undefined;
  };

  while (index < line.length) {
    const character = line[index]!;
    if (/\s/u.test(character)) {
      index += 1;
      continue;
    }
    if (character === "%") break;
    if (character === '"') {
      const end = line.indexOf('"', index + 1);
      if (end < 0) break;
      const chord = annotatedChordName(line.slice(index + 1, end));
      if (chord) pendingChord = chord;
      index = end + 1;
      continue;
    }
    if (character === "{") {
      const end = line.indexOf("}", index + 1);
      index = end < 0 ? line.length : end + 1;
      continue;
    }
    if (character === "!") {
      const end = line.indexOf("!", index + 1);
      index = end < 0 ? index + 1 : end + 1;
      continue;
    }
    if (character === "[") {
      const end = line.indexOf("]", index + 1);
      if (end > index) {
        const content = line.slice(index + 1, end);
        if (
          !content.includes(":") &&
          /^\s*(?:\^{1,2}|_{1,2}|=)?[A-Ga-g]/u.test(content)
        )
          pushEvent(false, index, end + 1);
        index = end + 1;
      } else {
        index += 1;
      }
      continue;
    }
    if (character === "|") {
      if (line[index - 1] !== "|") bar += 1;
      index += 1;
      continue;
    }

    const rest = /^(?<rest>[zxZX])(?<duration>\d*(?:\/\d*)?|\/+\d*)?/u.exec(
      line.slice(index),
    );
    if (rest) {
      pushEvent(true, index, index + rest[0].length);
      index += rest[0].length;
      continue;
    }

    const note =
      /^(?<accidental>\^{1,2}|_{1,2}|=)?(?<note>[A-Ga-g])(?<octave>[,']*)(?<duration>\d*(?:\/\d*)?|\/+\d*)?/u.exec(
        line.slice(index),
      );
    if (note) {
      pushEvent(false, index, index + note[0].length);
      index += note[0].length;
      continue;
    }
    index += 1;
  }
  return events;
}

interface AbcLyricToken {
  text: string;
  eventIndex: number;
  trailingSpace: boolean;
}

function splitLyricHyphens(word: string): string[] {
  return word
    .replaceAll("\\-", "\0")
    .split("-")
    .map((piece) => piece.replaceAll("\0", "-"));
}

function parseLyricTokens(
  text: string,
  events: readonly AbcMusicEvent[],
): AbcLyricToken[] {
  const tokens: AbcLyricToken[] = [];
  let eventCursor = 0;
  const nextPitchedEvent = () => {
    while (events[eventCursor]?.rest) eventCursor += 1;
  };
  const words = [...text.matchAll(/\S+/gu)];
  for (const wordMatch of words) {
    const word = wordMatch[0].replaceAll("\\%", "%").replaceAll("~", " ");
    if (word === "|") {
      const currentBar = eventCursor > 0 ? events[eventCursor - 1]?.bar : -1;
      const nextEvent = events.findIndex(
        (event, index) =>
          index >= eventCursor && event.bar > (currentBar ?? -1),
      );
      eventCursor = nextEvent >= 0 ? nextEvent : events.length;
      continue;
    }

    const underscoreCount = (word.match(/_/gu) ?? []).length;
    const withoutUnderscores = word.replaceAll("_", "");
    const wordEnd = (wordMatch.index ?? 0) + wordMatch[0].length;
    const endsWithHyphen =
      withoutUnderscores.endsWith("-") && !withoutUnderscores.endsWith("\\-");
    const whitespaceAfter = /\s/u.test(text[wordEnd] ?? "");
    const nextMeaningful = text.slice(wordEnd).trimStart().at(0);
    const lexicalHyphen =
      endsWithHyphen && whitespaceAfter && nextMeaningful !== "*";
    const pieces = splitLyricHyphens(withoutUnderscores);
    if (endsWithHyphen && pieces.at(-1) === "") pieces.pop();
    const tokenCountBefore = tokens.length;
    for (const piece of pieces) {
      if (piece === "*") {
        eventCursor += 1;
        continue;
      }
      nextPitchedEvent();
      if (piece) {
        tokens.push({
          text: piece,
          eventIndex: eventCursor,
          trailingSpace: false,
        });
      }
      eventCursor += 1;
    }
    eventCursor += underscoreCount;
    if (tokens.length > tokenCountBefore) {
      const lastToken = tokens[tokens.length - 1]!;
      if (lexicalHyphen) lastToken.text += "-";
      lastToken.trailingSpace = !endsWithHyphen && whitespaceAfter;
    }
  }
  return tokens;
}

interface AbcLyricLayout {
  paragraphBefore?: boolean;
  breaks?: { at: number; paragraph?: boolean }[];
}

const lyricLayoutPrefix = "%musicociel-lyrics";

function parseLyricLayout(line: string): AbcLyricLayout | undefined {
  try {
    const value: unknown = JSON.parse(line.slice(lyricLayoutPrefix.length));
    if (typeof value !== "object" || value === null) return undefined;
    const candidate = value as {
      paragraphBefore?: unknown;
      breaks?: unknown;
    };
    const breaks = Array.isArray(candidate.breaks)
      ? candidate.breaks.flatMap((item) => {
          if (typeof item !== "object" || item === null) return [];
          const breakItem = item as { at?: unknown; paragraph?: unknown };
          if (
            typeof breakItem.at !== "number" ||
            !Number.isInteger(breakItem.at) ||
            breakItem.at < 0
          )
            return [];
          return [
            {
              at: breakItem.at,
              ...(breakItem.paragraph === true
                ? { paragraph: true as const }
                : {}),
            },
          ];
        })
      : [];
    return {
      ...(candidate.paragraphBefore === true
        ? { paragraphBefore: true as const }
        : {}),
      breaks,
    };
  } catch {
    return undefined;
  }
}

function emptyLeadsheetLine(voice?: string): AbcLeadsheetLine {
  return { segments: [], empty: true, ...(voice ? { voice } : {}) };
}

interface LeadsheetAnchorContext {
  includeAnchors: boolean;
  includePlaybackTokens: boolean;
  tuneIndex: number;
  positionOffset: number;
  lyricIndex?: number;
}

function musicAnchor(
  events: readonly AbcMusicEvent[],
  firstEventIndex: number,
  lastEventIndex: number,
  context: LeadsheetAnchorContext,
): AbcLeadsheetAnchor | undefined {
  if (!context.includeAnchors) return undefined;
  const first = events[firstEventIndex];
  const last = events[lastEventIndex];
  if (!first || !last) return undefined;
  return {
    kind: "music",
    tuneIndex: context.tuneIndex,
    startChar: first.startChar,
    endChar: last.endChar,
    firstEventIndex,
    lastEventIndex,
    ...(context.lyricIndex !== undefined
      ? { lyricIndex: context.lyricIndex }
      : {}),
  };
}

function leadsheetLines(
  events: readonly AbcMusicEvent[],
  text: string,
  layout: AbcLyricLayout | undefined,
  voice: string | undefined,
  context: LeadsheetAnchorContext,
): AbcLeadsheetLine[] {
  const tokens = parseLyricTokens(text, events);
  if (!tokens.length) return [];
  let scanIndex = 0;
  let latestChord: string | undefined;
  let activeChord: string | undefined;

  const buildLine = (lineTokens: AbcLyricToken[]) => {
    const segments: AbcLeadsheetSegment[] = [];
    let current: AbcLeadsheetSegment | undefined;
    activeChord = undefined;
    for (const token of lineTokens) {
      while (scanIndex <= token.eventIndex && scanIndex < events.length) {
        latestChord = events[scanIndex]?.chord ?? latestChord;
        scanIndex += 1;
      }
      if (latestChord && latestChord !== activeChord) {
        if (current?.lyrics) segments.push(current);
        current = { chord: latestChord, lyrics: "" };
        activeChord = latestChord;
      }
      current ??= { lyrics: "" };
      current.lyrics += `${token.text}${token.trailingSpace ? " " : ""}`;
      const event = events[token.eventIndex];
      if (event && context.includePlaybackTokens) {
        current.playbackTokens ??= [];
        current.playbackTokens.push({
          text: `${token.text}${token.trailingSpace ? " " : ""}`,
          startChar: event.startChar + context.positionOffset,
          endChar: event.endChar + context.positionOffset,
          tuneIndex: context.tuneIndex,
        });
      }
    }
    if (current?.lyrics) segments.push(current);
    if (!segments.length) return undefined;
    const eventIndexes = lineTokens
      .map((token) => token.eventIndex)
      .filter((eventIndex) => events[eventIndex] !== undefined);
    const anchor = eventIndexes.length
      ? musicAnchor(
          events,
          Math.min(...eventIndexes),
          Math.max(...eventIndexes),
          context,
        )
      : undefined;
    return {
      segments,
      ...(voice ? { voice } : {}),
      ...(anchor ? { anchor } : {}),
    };
  };

  const breaksByPosition = new Map<number, boolean>();
  for (const breakItem of layout?.breaks ?? []) {
    if (breakItem.at <= 0 || breakItem.at >= tokens.length) continue;
    breaksByPosition.set(
      breakItem.at,
      (breaksByPosition.get(breakItem.at) ?? false) ||
        breakItem.paragraph === true,
    );
  }
  const breaks = [...breaksByPosition.entries()].sort(
    ([left], [right]) => left - right,
  );
  const lines: AbcLeadsheetLine[] = [];
  if (layout?.paragraphBefore) lines.push(emptyLeadsheetLine(voice));
  let start = 0;
  for (const [at, paragraph] of breaks) {
    const line = buildLine(tokens.slice(start, at));
    if (line) lines.push(line);
    if (paragraph) lines.push(emptyLeadsheetLine(voice));
    start = at;
  }
  const line = buildLine(tokens.slice(start));
  if (line) lines.push(line);
  return lines;
}

function chordOnlyLine(
  events: readonly AbcMusicEvent[],
  voice: string | undefined,
  context: LeadsheetAnchorContext,
): AbcLeadsheetLine | undefined {
  const segments: AbcLeadsheetSegment[] = [];
  for (const event of events) {
    if (!event.chord || event.chord === segments.at(-1)?.chord) continue;
    segments.push({ chord: event.chord, lyrics: "" });
  }
  if (!segments.length) return undefined;
  const anchor = musicAnchor(events, 0, events.length - 1, context);
  return {
    segments,
    ...(voice ? { voice } : {}),
    ...(anchor ? { anchor } : {}),
  };
}

interface AlignedLyrics {
  events: readonly AbcMusicEvent[];
  text: string;
  layout?: AbcLyricLayout;
  voice?: string;
  lyricIndex: number;
}

export interface ExtractAbcLeadsheetOptions {
  includeAnchors?: boolean;
  includePlaybackTokens?: boolean;
}

/**
 * Extracts a lightweight textual leadsheet from ABC notation.
 * Chord annotations are aligned to `w:` lyrics by their note positions. Music
 * rows without lyrics become chord-only rows. This is intentionally heuristic
 * rather than a full ABC engraving parser.
 */
export function extractAbcLeadsheet(
  abcSource: string,
  options: ExtractAbcLeadsheetOptions = {},
): AbcLeadsheetLine[] {
  const normalized = normalizeLineEndings(abcSource);
  const rawLines = normalized.split("\n");
  const lineOffsets: number[] = [];
  let nextLineOffset = 0;
  for (const rawLine of rawLines) {
    lineOffsets.push(nextLineOffset);
    nextLineOffset += rawLine.length + 1;
  }

  const lines: AbcLeadsheetLine[] = [];
  let inTuneHeader = false;
  let tuneIndex = -1;
  let endWordIndex = 0;
  let pendingMusic:
    { events: AbcMusicEvent[]; used: boolean; lyricIndex: number } | undefined;
  let pendingAligned: AlignedLyrics | undefined;
  let lyricLayout: AbcLyricLayout | undefined;
  let currentVoice: string | undefined;
  const currentTuneIndex = () => Math.max(0, tuneIndex);
  const tuneOffsets = [...normalized.matchAll(/^X:/gmu)].map(
    (match) => match.index ?? 0,
  );
  const anchorContext = (lyricIndex?: number): LeadsheetAnchorContext => {
    const contextTuneIndex = currentTuneIndex();
    return {
      includeAnchors: options.includeAnchors === true,
      includePlaybackTokens: options.includePlaybackTokens === true,
      tuneIndex: contextTuneIndex,
      positionOffset: -(tuneOffsets[contextTuneIndex] ?? 0),
      ...(lyricIndex !== undefined ? { lyricIndex } : {}),
    };
  };

  const flushUnusedMusic = () => {
    if (!pendingMusic || pendingMusic.used) return;
    const line = chordOnlyLine(
      pendingMusic.events,
      currentVoice,
      anchorContext(),
    );
    if (line) lines.push(line);
  };
  const flushPending = () => {
    if (!pendingAligned) return;
    lines.push(
      ...leadsheetLines(
        pendingAligned.events,
        pendingAligned.text,
        pendingAligned.layout,
        pendingAligned.voice,
        anchorContext(pendingAligned.lyricIndex),
      ),
    );
    pendingAligned = undefined;
  };

  for (const [lineIndex, rawLine] of rawLines.entries()) {
    const lineStart = lineOffsets[lineIndex]!;
    const trimmed = rawLine.trim();
    if (pendingAligned) {
      const body = stripAbcComment(trimmed);
      if (body.endsWith("\\")) {
        pendingAligned.text += ` ${body.slice(0, -1)}`;
        continue;
      }
      pendingAligned.text += ` ${body}`;
      flushPending();
      continue;
    }

    if (trimmed.startsWith(lyricLayoutPrefix)) {
      lyricLayout = parseLyricLayout(trimmed);
      continue;
    }
    if (/^X:/u.test(trimmed)) {
      flushUnusedMusic();
      pendingMusic = undefined;
      currentVoice = undefined;
      inTuneHeader = true;
      tuneIndex += 1;
      endWordIndex = 0;
      continue;
    }
    const voiceMatch = /^V:\s*([^\s]+)/u.exec(trimmed);
    if (!inTuneHeader && voiceMatch) {
      flushUnusedMusic();
      pendingMusic = undefined;
      lyricLayout = undefined;
      currentVoice = voiceMatch[1];
      continue;
    }
    if (/^w:/u.test(trimmed)) {
      if (!pendingMusic) continue;
      pendingMusic.used = true;
      const lyricIndex = pendingMusic.lyricIndex;
      pendingMusic.lyricIndex += 1;
      const body = stripAbcComment(trimmed.slice(2));
      if (body.endsWith("\\")) {
        pendingAligned = {
          events: pendingMusic.events,
          text: body.slice(0, -1),
          lyricIndex,
          ...(lyricLayout ? { layout: lyricLayout } : {}),
          ...(currentVoice ? { voice: currentVoice } : {}),
        };
      } else {
        lines.push(
          ...leadsheetLines(
            pendingMusic.events,
            body,
            lyricLayout,
            currentVoice,
            anchorContext(lyricIndex),
          ),
        );
      }
      lyricLayout = undefined;
      continue;
    }
    if (/^W:/u.test(trimmed)) {
      flushUnusedMusic();
      pendingMusic = undefined;
      const currentEndWordIndex = endWordIndex;
      endWordIndex += 1;
      const body = stripAbcComment(trimmed.slice(2))
        .replaceAll("\\%", "%")
        .trim();
      if (body) {
        lines.push({
          segments: [{ lyrics: body }],
          ...(options.includeAnchors
            ? {
                anchor: {
                  kind: "endWords" as const,
                  tuneIndex: currentTuneIndex(),
                  endWordIndex: currentEndWordIndex,
                  startChar: lineStart,
                  endChar: lineStart + rawLine.length,
                },
              }
            : {}),
        });
      }
      continue;
    }
    if (/^K:/u.test(trimmed)) {
      inTuneHeader = false;
      continue;
    }
    if (inTuneHeader || abcHeaderLinePattern.test(trimmed)) continue;

    const music = stripAbcComment(rawLine);
    if (music.trim()) {
      flushUnusedMusic();
      pendingMusic = {
        events: scanMusicEvents(music, lineStart),
        used: false,
        lyricIndex: 0,
      };
    }
  }
  flushPending();
  flushUnusedMusic();
  return lines;
}

function chordProValue(value: string): string {
  return value.replace(/[{}]/gu, "").trim();
}

function directive(name: string, value: string | undefined): string[] {
  return value ? [`{${name}: ${chordProValue(value)}}`] : [];
}

export function abcToChordPro(source: string): string {
  const metadata = abcMetadata(source);
  return [
    ...directive("title", metadata.title),
    ...directive("artist", metadata.artist),
    ...directive("key", metadata.key),
    ...directive("tempo", metadata.tempo),
    "",
    "{start_of_abc}",
    normalizeLineEndings(source).trim(),
    "{end_of_abc}",
    "",
  ].join("\n");
}
