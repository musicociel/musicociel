import type { Page } from "@musicociel/auth";

export function buildPagedListUrl(
  baseUrl: string,
  q: string,
  offset: number,
  limit: number,
): string {
  const hashIndex = baseUrl.indexOf("#");
  const url = hashIndex < 0 ? baseUrl : baseUrl.slice(0, hashIndex);
  const hash = hashIndex < 0 ? "" : baseUrl.slice(hashIndex);
  const queryIndex = url.indexOf("?");
  const path = queryIndex < 0 ? url : url.slice(0, queryIndex);
  const query = queryIndex < 0 ? "" : url.slice(queryIndex + 1);
  const entries = query
    .split("&")
    .filter(Boolean)
    .filter((entry) => {
      const key = entry.split("=", 1)[0] ?? "";
      let decodedKey = key;
      try {
        decodedKey = decodeURIComponent(key.replace(/\+/gu, " "));
      } catch {
        return true;
      }
      return !["q", "offset", "limit"].includes(decodedKey);
    });
  entries.push(
    `q=${encodeURIComponent(q)}`,
    `offset=${offset}`,
    `limit=${limit}`,
  );
  return `${path}?${entries.join("&")}${hash}`;
}

export class PagedList<T> {
  q = $state("");
  items = $state<T[]>([]);
  total = $state(0);
  loading = $state(false);
  error = $state("");

  private sequence = 0;
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private readonly limit: number;
  private readonly debounceMs: number;

  constructor(
    private readonly url: string | (() => string),
    options: { limit?: number; debounceMs?: number } = {},
  ) {
    this.limit = options.limit ?? 50;
    this.debounceMs = options.debounceMs ?? 250;
  }

  get hasMore(): boolean {
    return this.items.length < this.total;
  }

  setQuery(q: string): void {
    this.q = q;
    this.sequence += 1;
    this.items = [];
    this.total = 0;
    this.error = "";
    this.loading = false;
    if (this.timeout) clearTimeout(this.timeout);
    this.timeout = setTimeout(() => {
      this.timeout = undefined;
      void this.reload();
    }, this.debounceMs);
  }

  async reload(): Promise<void> {
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = undefined;
    }
    const sequence = ++this.sequence;
    this.loading = true;
    this.error = "";
    try {
      const page = await this.fetchPage(0);
      if (sequence !== this.sequence) return;
      this.items = page.items;
      this.total = page.total;
    } catch {
      if (sequence === this.sequence) this.error = "load_failed";
    } finally {
      if (sequence === this.sequence) this.loading = false;
    }
  }

  async loadMore(): Promise<void> {
    if (this.loading || !this.hasMore) return;
    const sequence = ++this.sequence;
    const offset = this.items.length;
    this.loading = true;
    this.error = "";
    try {
      const page = await this.fetchPage(offset);
      if (sequence !== this.sequence) return;
      this.items = [...this.items, ...page.items];
      this.total = page.total;
    } catch {
      if (sequence === this.sequence) this.error = "load_failed";
    } finally {
      if (sequence === this.sequence) this.loading = false;
    }
  }

  private async fetchPage(offset: number): Promise<Page<T>> {
    const baseUrl = typeof this.url === "function" ? this.url() : this.url;
    const response = await fetch(
      buildPagedListUrl(baseUrl, this.q, offset, this.limit),
      { cache: "no-store" },
    );
    if (!response.ok) throw new Error("page_request_failed");
    return (await response.json()) as Page<T>;
  }
}
