import type { Publication } from "./index.js";
import { sha256 } from "./sha256.js";
export { sha256 };

export interface PublicationFileMetadata {
  sha256: string;
  version?: string;
}

export interface PublicationFileWrite extends PublicationFileMetadata {
  path: string;
  bytes: Uint8Array;
}

export interface PublicationBatch {
  writes: PublicationFileWrite[];
  versionUpdates: Array<{ path: string; version: string }>;
  removals: string[];
  meta?: Record<string, string>;
}

export interface PublicationSyncProgress {
  done: number;
  total: number;
}

export interface PublicationStore {
  get(
    path: string,
  ): Promise<
    { bytes: Uint8Array; sha256: string; version?: string } | undefined
  >;
  put(
    path: string,
    bytes: Uint8Array,
    sha256: string,
    version?: string,
  ): Promise<void>;
  delete(path: string): Promise<void>;
  list(): Promise<string[]>;
  getMeta(key: string): Promise<string | undefined>;
  putMeta(key: string, value: string): Promise<void>;
  listMetadata?(): Promise<Array<{ path: string } & PublicationFileMetadata>>;
  writeBatch?(batch: PublicationBatch): Promise<void>;
}

export class MemoryPublicationStore implements PublicationStore {
  private files = new Map<
    string,
    { bytes: Uint8Array; sha256: string; version?: string }
  >();
  private meta = new Map<string, string>();

  async get(path: string) {
    const file = this.files.get(path);
    return file
      ? {
          bytes: new Uint8Array(file.bytes),
          sha256: file.sha256,
          ...(file.version ? { version: file.version } : {}),
        }
      : undefined;
  }
  async put(path: string, bytes: Uint8Array, sha256: string, version?: string) {
    this.files.set(path, {
      bytes: new Uint8Array(bytes),
      sha256,
      ...(version ? { version } : {}),
    });
  }
  async delete(path: string) {
    this.files.delete(path);
  }
  async list() {
    return [...this.files.keys()];
  }
  async getMeta(key: string) {
    return this.meta.get(key);
  }
  async putMeta(key: string, value: string) {
    this.meta.set(key, value);
  }
  async listMetadata() {
    return [...this.files].map(([path, file]) => ({
      path,
      sha256: file.sha256,
      ...(file.version ? { version: file.version } : {}),
    }));
  }
  async writeBatch(batch: PublicationBatch): Promise<void> {
    for (const file of batch.writes) {
      this.files.set(file.path, {
        bytes: new Uint8Array(file.bytes),
        sha256: file.sha256,
        ...(file.version ? { version: file.version } : {}),
      });
    }
    for (const update of batch.versionUpdates) {
      const file = this.files.get(update.path);
      if (file) file.version = update.version;
    }
    for (const path of batch.removals) this.files.delete(path);
    for (const [key, value] of Object.entries(batch.meta ?? {}))
      this.meta.set(key, value);
  }
}

function validFilePath(path: string): boolean {
  return (
    !!path &&
    !path.includes("\0") &&
    !path.startsWith("/") &&
    !/^[a-zA-Z]:(?:$|[\\/])/.test(path) &&
    !path.includes("\\") &&
    !path
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git",
      )
  );
}

async function digestSha256(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256(bytes);
  const input = new Uint8Array(bytes.byteLength);
  input.set(bytes);
  const digest = new Uint8Array(await subtle.digest("SHA-256", input.buffer));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

async function listMetadata(
  store: PublicationStore,
): Promise<Array<{ path: string } & PublicationFileMetadata>> {
  if (store.listMetadata) return store.listMetadata();
  const result: Array<{ path: string } & PublicationFileMetadata> = [];
  for (const path of await store.list()) {
    const file = await store.get(path);
    if (file) {
      result.push({
        path,
        sha256: file.sha256,
        ...(file.version ? { version: file.version } : {}),
      });
    }
  }
  return result;
}

async function writeBatch(
  store: PublicationStore,
  batch: PublicationBatch,
): Promise<void> {
  if (store.writeBatch) return store.writeBatch(batch);
  for (const file of batch.writes) {
    await store.put(file.path, file.bytes, file.sha256, file.version);
  }
  for (const update of batch.versionUpdates) {
    const file = await store.get(update.path);
    if (file)
      await store.put(update.path, file.bytes, file.sha256, update.version);
  }
  for (const path of batch.removals) await store.delete(path);
  for (const [key, value] of Object.entries(batch.meta ?? {}))
    await store.putMeta(key, value);
}

// Browsers commonly allow six HTTP/1.1 connections per origin. Leave some
// capacity for interactive requests instead of saturating all of them.
const PUBLICATION_DOWNLOAD_CONCURRENCY = 4;
let activePublicationDownloads = 0;
const publicationDownloadQueue: Array<() => void> = [];

function acquirePublicationDownload(): Promise<void> {
  if (activePublicationDownloads < PUBLICATION_DOWNLOAD_CONCURRENCY) {
    activePublicationDownloads += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    publicationDownloadQueue.push(resolve);
  });
}

function releasePublicationDownload(): void {
  const next = publicationDownloadQueue.shift();
  if (next) next();
  else activePublicationDownloads -= 1;
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  let failure: unknown;
  async function worker(): Promise<void> {
    while (!failed) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index]!, index);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
        return;
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker()),
  );
  if (failed) throw failure;
  return results;
}

export async function syncPublication(options: {
  fetch: typeof fetch;
  baseUrl: string;
  store: PublicationStore;
  includeLfs?: boolean;
  onProgress?: (progress: PublicationSyncProgress) => void;
}): Promise<{ downloaded: string[]; deleted: string[]; version: string }> {
  const fetcher = options.fetch;
  const manifestBase = options.baseUrl.endsWith("/")
    ? options.baseUrl
    : `${options.baseUrl}/`;
  const manifestUrl = new URL("publication.json", manifestBase);
  const versionMetaKey = options.includeLfs
    ? "publicationVersion:v2:lfs"
    : "publicationVersion:v2";
  const cachedVersion = await options.store.getMeta(versionMetaKey);
  const conditional =
    cachedVersion && /^[0-9a-f]{40}([0-9a-f]{24})?$/u.test(cachedVersion)
      ? { "If-None-Match": `"${cachedVersion}"` }
      : undefined;
  const response = await fetcher(manifestUrl, {
    cache: "no-cache",
    ...(conditional ? { headers: conditional } : {}),
  });
  if (response.status === 304 && cachedVersion) {
    return { downloaded: [], deleted: [], version: cachedVersion };
  }
  if (!response.ok)
    throw new Error(`Could not fetch publication: HTTP ${response.status}`);
  const finalManifestUrl = response.url
    ? new URL(response.url, manifestUrl)
    : manifestUrl;
  const publication = (await response.json()) as Publication;
  if (
    publication.format !== 1 ||
    !Array.isArray(publication.files) ||
    (publication.base !== undefined &&
      (typeof publication.base !== "string" ||
        publication.base.trim() !== publication.base ||
        publication.base.startsWith("/") ||
        publication.base.includes("\\") ||
        /^[a-z][a-z\d+.-]*:/i.test(publication.base))) ||
    !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(publication.version)
  ) {
    throw new Error("Invalid publication manifest");
  }
  if (
    publication.files.some(
      (file) =>
        !validFilePath(file.path) ||
        !/^[0-9a-f]{64}$/.test(file.sha256) ||
        !Number.isInteger(file.size) ||
        file.size < 0 ||
        (file.lfs !== undefined && typeof file.lfs !== "boolean"),
    )
  ) {
    throw new Error("Invalid publication file entry");
  }
  if (cachedVersion === publication.version) {
    return { downloaded: [], deleted: [], version: publication.version };
  }
  const publicationBase =
    publication.base && !publication.base.endsWith("/")
      ? `${publication.base}/`
      : (publication.base ?? "");
  if (
    new URL(publicationBase, finalManifestUrl).origin !==
    finalManifestUrl.origin
  )
    throw new Error("Invalid publication manifest");
  const filesToSync = options.includeLfs
    ? publication.files
    : publication.files.filter((file) => !file.lfs);
  const available = new Set(filesToSync.map((file) => file.path));
  const metadata = await listMetadata(options.store);
  const metadataByPath = new Map(metadata.map((file) => [file.path, file]));
  const changed: typeof filesToSync = [];
  const versionUpdates: Array<{ path: string; version: string }> = [];
  for (const file of filesToSync) {
    const existing = metadataByPath.get(file.path);
    if (existing?.sha256 === file.sha256) {
      if (existing.version !== publication.version)
        versionUpdates.push({ path: file.path, version: publication.version });
    } else {
      changed.push(file);
    }
  }
  const deleted: string[] = [];
  for (const file of metadata) {
    if (!available.has(file.path)) deleted.push(file.path);
  }

  if (changed.length) options.onProgress?.({ done: 0, total: changed.length });
  let downloadedCount = 0;
  const staged = await mapConcurrent(
    changed,
    PUBLICATION_DOWNLOAD_CONCURRENCY,
    async (file) => {
      const encodedPath = file.path
        .split("/")
        .map(encodeURIComponent)
        .join("/");
      const fileUrl = new URL(
        `${publicationBase}${encodedPath}`,
        finalManifestUrl,
      );
      if (fileUrl.origin !== finalManifestUrl.origin)
        throw new Error("Invalid publication manifest");
      await acquirePublicationDownload();
      let bytes: Uint8Array;
      try {
        const fileResponse = await fetcher(fileUrl);
        if (!fileResponse.ok)
          throw new Error(
            `Could not fetch ${file.path}: HTTP ${fileResponse.status}`,
          );
        bytes = new Uint8Array(await fileResponse.arrayBuffer());
      } finally {
        releasePublicationDownload();
      }
      if (
        bytes.byteLength !== file.size ||
        (await digestSha256(bytes)) !== file.sha256
      )
        throw new Error(`Integrity check failed for ${file.path}`);
      downloadedCount += 1;
      options.onProgress?.({ done: downloadedCount, total: changed.length });
      return {
        path: file.path,
        bytes,
        sha256: file.sha256,
        version: publication.version,
      };
    },
  );

  await writeBatch(options.store, {
    writes: staged,
    versionUpdates,
    removals: deleted,
    meta: { [versionMetaKey]: publication.version },
  });
  return {
    downloaded: staged.map((file) => file.path),
    deleted,
    version: publication.version,
  };
}
