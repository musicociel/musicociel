const databaseName = "musicociel-soundfonts";
const storeName = "soundfonts";

interface StoredSoundfont {
  key: string;
  blob: Blob;
  storedAt: number;
}

const memoryCache = new Map<string, ArrayBuffer>();
const pendingLoads = new Map<string, Promise<ArrayBuffer>>();

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve(), { once: true });
    transaction.addEventListener(
      "abort",
      () =>
        reject(transaction.error ?? new Error("IndexedDB transaction aborted")),
      { once: true },
    );
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("IndexedDB is unavailable"));
      return;
    }
    const request = indexedDB.open(databaseName, 2);
    request.onupgradeneeded = () => {
      if (request.result.objectStoreNames.contains(storeName)) {
        request.result.deleteObjectStore(storeName);
      }
      request.result.createObjectStore(storeName, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open soundfont cache"));
  });
}

async function readCached(key: string): Promise<ArrayBuffer | undefined> {
  try {
    const database = await openDatabase();
    const transaction = database.transaction(storeName, "readonly");
    const completion = transactionComplete(transaction);
    const stored = (await requestResult(
      transaction.objectStore(storeName).get(key),
    )) as StoredSoundfont | undefined;
    await completion;
    database.close();
    return stored ? await stored.blob.arrayBuffer() : undefined;
  } catch {
    return undefined;
  }
}

async function writeCached(key: string, bytes: ArrayBuffer): Promise<void> {
  try {
    const database = await openDatabase();
    const transaction = database.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    const keys = (await requestResult(store.getAllKeys())) as IDBValidKey[];
    for (const staleKey of keys) {
      if (staleKey !== key) store.delete(staleKey);
    }
    store.put({
      key,
      blob: new Blob([bytes]),
      storedAt: Date.now(),
    } satisfies StoredSoundfont);
    await transactionComplete(transaction);
    database.close();
  } catch {
    // The network copy remains usable even when persistent caching fails.
  }
}

function isSoundfontBytes(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 12) return false;
  const header = new Uint8Array(bytes, 0, 12);
  const text = Array.from(header, (byte) => String.fromCharCode(byte)).join("");
  return text.startsWith("RIFF") && text.slice(8, 12) === "sfbk";
}

export async function loadSoundfontBytes(url: string): Promise<ArrayBuffer> {
  const memory = memoryCache.get(url);
  if (memory) return memory;
  const pending = pendingLoads.get(url);
  if (pending) return pending;

  const load = (async () => {
    const cached = await readCached(url);
    if (cached && isSoundfontBytes(cached)) {
      memoryCache.set(url, cached);
      return cached;
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Could not load soundfont (HTTP ${response.status})`);
    }
    const bytes = await response.arrayBuffer();
    if (!isSoundfontBytes(bytes)) throw new Error("Soundfont file is invalid");
    memoryCache.set(url, bytes);
    await writeCached(url, bytes);
    return bytes;
  })();

  pendingLoads.set(url, load);
  try {
    return await load;
  } finally {
    pendingLoads.delete(url);
  }
}
