import type { CachedLibrary } from "./library.js";
import { matchesSearchTerms, searchTerms } from "./search.js";

export type SongTableKind = "song" | "setlist";
export type SongTableColumn =
  "title" | "artist" | "key" | "library" | "folder" | "file";

export interface SongTableRow {
  kind: SongTableKind;
  library: string;
  path: string;
  title: string;
  artist?: string;
  key?: string;
}

export interface SongTableSort {
  column: SongTableColumn;
  descending: boolean;
}

export interface SongTableSettings {
  columns: SongTableColumn[];
  sort: SongTableSort;
  kind: SongTableKind;
}

export const SONG_TABLE_PAGE_SIZE = 50;

export const DEFAULT_SONG_TABLE_SETTINGS: SongTableSettings = {
  columns: ["title", "artist", "key", "library"],
  sort: { column: "title", descending: false },
  kind: "song",
};

const columns = new Set<SongTableColumn>([
  "title",
  "artist",
  "key",
  "library",
  "folder",
  "file",
]);
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function songTableRows(
  libraries: Array<{ name: string; content: CachedLibrary }>,
): SongTableRow[] {
  return libraries.flatMap(({ name, content }) => [
    ...content.songs.map((song) => ({
      kind: "song" as const,
      library: name,
      path: song.path,
      title: song.metadataTitle ?? song.title,
      ...(song.artist ? { artist: song.artist } : {}),
      ...(song.key ? { key: song.key } : {}),
    })),
    ...content.setlists.map((setlist) => ({
      kind: "setlist" as const,
      library: name,
      path: setlist.path,
      title: setlist.title,
    })),
  ]);
}

export function songTableValue(
  row: SongTableRow,
  column: SongTableColumn,
): string {
  switch (column) {
    case "title":
      return row.title;
    case "artist":
      return row.artist ?? "";
    case "key":
      return row.key ?? "";
    case "library":
      return row.library;
    case "folder": {
      const slash = row.path.lastIndexOf("/");
      return slash < 0 ? "" : row.path.slice(0, slash);
    }
    case "file":
      return row.path.slice(row.path.lastIndexOf("/") + 1);
  }
}

export function songTablePage(
  rows: SongTableRow[],
  options: {
    query: string;
    kind: SongTableKind;
    sort: SongTableSort;
    page: number;
    pageSize?: number;
  },
): { rows: SongTableRow[]; page: number; pageCount: number; total: number } {
  const terms = searchTerms(options.query);
  const filtered = rows.filter(
    (row) =>
      row.kind === options.kind &&
      matchesSearchTerms(
        [row.title, row.artist ?? "", row.library, row.path],
        terms,
      ),
  );
  const descending = options.sort.descending;
  const compareColumn = (
    left: SongTableRow,
    right: SongTableRow,
    column: SongTableColumn,
    reverse: boolean,
  ) => {
    const leftValue = songTableValue(left, column);
    const rightValue = songTableValue(right, column);
    const leftEmpty = !leftValue.trim();
    const rightEmpty = !rightValue.trim();
    if (leftEmpty !== rightEmpty) return leftEmpty ? 1 : -1;
    if (leftEmpty) return 0;
    const order = collator.compare(leftValue, rightValue);
    return reverse ? -order : order;
  };
  filtered.sort((left, right) => {
    const primary = compareColumn(left, right, options.sort.column, descending);
    if (primary) return primary;
    for (const column of ["title", "library"] as const) {
      if (column === options.sort.column) continue;
      const tie = compareColumn(left, right, column, false);
      if (tie) return tie;
    }
    return collator.compare(left.path, right.path);
  });

  const pageSize = Number.isFinite(options.pageSize)
    ? Math.max(1, Math.floor(options.pageSize!))
    : SONG_TABLE_PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const requestedPage = Number.isFinite(options.page)
    ? Math.floor(options.page)
    : 0;
  const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
  return {
    rows: filtered.slice(page * pageSize, (page + 1) * pageSize),
    page,
    pageCount,
    total: filtered.length,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isColumn(value: unknown): value is SongTableColumn {
  return typeof value === "string" && columns.has(value as SongTableColumn);
}

function defaults(): SongTableSettings {
  return {
    columns: [...DEFAULT_SONG_TABLE_SETTINGS.columns],
    sort: { ...DEFAULT_SONG_TABLE_SETTINGS.sort },
    kind: DEFAULT_SONG_TABLE_SETTINGS.kind,
  };
}

export function parseSongTableSettings(value: unknown): SongTableSettings {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return defaults();
    }
  }
  if (!isRecord(parsed)) return defaults();

  const parsedColumns = Array.isArray(parsed.columns)
    ? [...new Set(parsed.columns.filter(isColumn))]
    : [...DEFAULT_SONG_TABLE_SETTINGS.columns];
  if (!parsedColumns.includes("title")) parsedColumns.unshift("title");

  const parsedSort = isRecord(parsed.sort) ? parsed.sort : {};
  return {
    columns: parsedColumns,
    sort: {
      column: isColumn(parsedSort.column)
        ? parsedSort.column
        : DEFAULT_SONG_TABLE_SETTINGS.sort.column,
      descending:
        typeof parsedSort.descending === "boolean"
          ? parsedSort.descending
          : DEFAULT_SONG_TABLE_SETTINGS.sort.descending,
    },
    kind:
      parsed.kind === "setlist" || parsed.kind === "song"
        ? parsed.kind
        : DEFAULT_SONG_TABLE_SETTINGS.kind,
  };
}
