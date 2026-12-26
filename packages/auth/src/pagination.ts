export interface PageParams {
  q: string;
  offset: number;
  limit: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
}

function parseInteger(value: string | null, fallback: number): number {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

export function parsePageParams(
  sp: URLSearchParams,
  opts: { defaultLimit?: number; maxLimit?: number } = {},
): PageParams {
  const maxLimit = Math.max(1, Math.floor(opts.maxLimit ?? 200));
  const defaultLimit = Math.min(
    maxLimit,
    Math.max(1, Math.floor(opts.defaultLimit ?? 50)),
  );
  return {
    q: (sp.get("q") ?? "").trim().slice(0, 100),
    offset: Math.max(0, parseInteger(sp.get("offset"), 0)),
    limit: Math.min(
      maxLimit,
      Math.max(1, parseInteger(sp.get("limit"), defaultLimit)),
    ),
  };
}

function normalizeSearchText(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

export function matchesQuery(text: string, q: string): boolean {
  const normalizedText = normalizeSearchText(text);
  const tokens = normalizeSearchText(q.trim()).split(/\s+/u).filter(Boolean);
  return tokens.every((token) => normalizedText.includes(token));
}

export function paginate<T>(
  items: readonly T[],
  params: PageParams,
  searchText: (item: T) => string,
): Page<T> {
  const filtered = items.filter((item) =>
    matchesQuery(searchText(item), params.q),
  );
  return {
    items: filtered.slice(params.offset, params.offset + params.limit),
    total: filtered.length,
    offset: params.offset,
    limit: params.limit,
  };
}
