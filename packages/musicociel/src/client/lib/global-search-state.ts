const storageKey = "musicociel.globalSearch.query";
type Subscriber = (query: string) => void;

function storedQuery(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(storageKey) ?? "";
  } catch {
    return "";
  }
}

let query = storedQuery();
const subscribers = new Set<Subscriber>();

function persistQuery(value: string) {
  if (typeof window === "undefined") return;
  try {
    if (value) window.sessionStorage.setItem(storageKey, value);
    else window.sessionStorage.removeItem(storageKey);
  } catch {
    return;
  }
}

export const globalSearchQuery = {
  subscribe(subscriber: Subscriber) {
    subscribers.add(subscriber);
    subscriber(query);
    return () => subscribers.delete(subscriber);
  },
  set(value: string) {
    if (value === query) return;
    query = value;
    persistQuery(query);
    for (const subscriber of subscribers) subscriber(query);
  },
};
