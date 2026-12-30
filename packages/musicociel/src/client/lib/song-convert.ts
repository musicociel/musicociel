import {
  chordProFromOpenSong,
  fromChordPro,
  type ConversionWarning,
} from "@musicociel/opensong";
import { songFormat, type SongFormat } from "../../core/index.js";

export type { ConversionWarning };

export interface Conversion {
  content: string;
  format: SongFormat;
  warnings: ConversionWarning[];
}

export function contentFormat(content: string): SongFormat {
  return songFormat("", content) ?? "chordpro";
}

export function canConvertSongFormat(format: SongFormat): boolean {
  return format === "chordpro" || format === "opensong";
}

export function convertSong(content: string, format: SongFormat): Conversion {
  if (!canConvertSongFormat(format))
    throw new Error("Notation conversion is not supported");
  if (contentFormat(content) === format)
    return { content, format, warnings: [] };
  if (format === "opensong") {
    const { xml, warnings } = fromChordPro(content);
    return { content: xml, format, warnings };
  }
  const { source, warnings } = chordProFromOpenSong(content);
  return { content: source, format, warnings };
}

function extensionForSongFormat(format: SongFormat): string {
  if (format === "opensong") return "opensong";
  if (format === "abc") return "abc";
  if (format === "nwctxt") return "nwctxt";
  return "cho";
}

export function ensureSongExtension(path: string, format: SongFormat): string {
  if (songFormat(path) === format) return path;
  return `${path}.${extensionForSongFormat(format)}`;
}

export function convertedPath(path: string, format: SongFormat): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!name || songFormat(path) === format) return path;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? path.slice(0, path.length - name.length + dot) : path;
  return ensureSongExtension(stem, format);
}
