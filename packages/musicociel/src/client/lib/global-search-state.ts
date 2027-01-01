import {
  GLOBAL_SEARCH_VOICE_COUNT_OPTIONS,
  type GlobalSearchFilters,
  type GlobalSearchVoiceCountFilter,
} from "./global-search.js";

export type GlobalSearchKind = "songs" | "setlists";

type Subscriber<T> = (value: T) => void;

function readStorage(key: string): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.sessionStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeStorage(key: string, value: string | undefined): void {
  if (typeof window === "undefined") return;
  try {
    if (value === undefined) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    return;
  }
}

interface SessionStore<T> {
  subscribe(subscriber: Subscriber<T>): () => void;
  set(value: T): void;
  update(updater: (value: T) => T): void;
}

function createSessionStore<T>(options: {
  key: string;
  initial: T;
  parse: (raw: string) => T;
  serialize: (value: T) => string | undefined;
  normalize: (value: T) => T;
}): SessionStore<T> {
  const stored = readStorage(options.key);
  let value = options.normalize(
    stored === undefined ? options.initial : options.parse(stored),
  );
  const subscribers = new Set<Subscriber<T>>();

  function persist() {
    writeStorage(options.key, options.serialize(value));
  }

  function set(next: T) {
    const normalized = options.normalize(next);
    if (options.serialize(normalized) === options.serialize(value)) return;
    value = normalized;
    persist();
    for (const subscriber of subscribers) subscriber(value);
  }

  return {
    subscribe(subscriber: Subscriber<T>) {
      subscribers.add(subscriber);
      subscriber(value);
      return () => {
        subscribers.delete(subscriber);
      };
    },
    set,
    update(updater: (value: T) => T) {
      set(updater(value));
    },
  };
}

export function normalizeGlobalSearchFilters(
  input: unknown,
): GlobalSearchFilters {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  const filters: GlobalSearchFilters = {};
  if (source.requireScore === true) filters.requireScore = true;
  if (source.requireLyrics === true) filters.requireLyrics = true;
  if (source.requireChords === true) filters.requireChords = true;
  if (Array.isArray(source.voiceCounts)) {
    const selected = new Set<GlobalSearchVoiceCountFilter>();
    for (const option of source.voiceCounts) {
      if (
        GLOBAL_SEARCH_VOICE_COUNT_OPTIONS.includes(
          option as GlobalSearchVoiceCountFilter,
        )
      )
        selected.add(option as GlobalSearchVoiceCountFilter);
    }
    const voiceCounts = GLOBAL_SEARCH_VOICE_COUNT_OPTIONS.filter((option) =>
      selected.has(option),
    );
    if (voiceCounts.length) filters.voiceCounts = voiceCounts;
  }
  if (Array.isArray(source.libraries)) {
    const libraries = [
      ...new Set(
        source.libraries.filter(
          (library): library is string =>
            typeof library === "string" && library.trim().length > 0,
        ),
      ),
    ];
    if (libraries.length) filters.libraries = libraries;
  }
  return filters;
}

export const globalSearchQuery = createSessionStore<string>({
  key: "musicociel.globalSearch.query",
  initial: "",
  parse: (raw) => raw,
  serialize: (value) => value || undefined,
  normalize: (value) => value,
});

export const globalSearchKind = createSessionStore<GlobalSearchKind>({
  key: "musicociel.globalSearch.kind",
  initial: "songs",
  parse: (raw) => (raw === "setlists" ? "setlists" : "songs"),
  serialize: (value) => (value === "songs" ? undefined : value),
  normalize: (value) => (value === "setlists" ? "setlists" : "songs"),
});

export const globalSearchFilters = createSessionStore<GlobalSearchFilters>({
  key: "musicociel.globalSearch.filters",
  initial: {},
  parse: (raw) => {
    try {
      return normalizeGlobalSearchFilters(JSON.parse(raw));
    } catch {
      return {};
    }
  },
  serialize: (value) =>
    Object.keys(value).length ? JSON.stringify(value) : undefined,
  normalize: normalizeGlobalSearchFilters,
});
