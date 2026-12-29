import {
  normalizeRepositoryPath,
  RepositoryAccessError,
  RepositoryConflictError,
  toBytes,
  toText,
  type OpfsDirectoryProvider,
  type RepositoryAccess,
  type RepositoryBackend,
  type RepositoryCapabilities,
  type RepositoryEntry,
  type RepositoryFileChange,
  type RepositoryWriteOptions,
  type RepositoryWriteResult,
} from "@musicociel/repository";
import { sha256 } from "@musicociel/publication/client";
import {
  commitFromWriteResponse,
  libraryFileUrl,
  librarySnapshotUrl,
} from "./api.js";
import { syncLibraryPublication } from "./library.js";
import {
  isLocalLibraryId,
  localRepositories,
  type LocalRepositoryManager,
} from "./local-repositories.js";
import {
  createPublicationStore,
  type ClientPublicationStore,
} from "./storage.js";

export interface RemoteRepositoryOptions {
  readonly access?: RepositoryAccess;
  readonly fetcher?: typeof fetch;
  readonly origin?: string;
  readonly pageUrl?: string;
  readonly preferOpfs?: boolean;
  readonly getDirectory?: OpfsDirectoryProvider;
  readonly store?: ClientPublicationStore;
}

function normalizeWriteOptions(
  options?: string | RepositoryWriteOptions,
): RepositoryWriteOptions {
  return typeof options === "string" ? { message: options } : (options ?? {});
}

function commitFromEtag(etag: string | null): string | undefined {
  const commit = etag?.replace(/^"|"$/gu, "");
  return commit && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit)
    ? commit
    : undefined;
}

async function writeResponseCommit(
  response: Response,
): Promise<string | undefined> {
  try {
    return await commitFromWriteResponse(response);
  } catch {
    return undefined;
  }
}

export class RemoteRepository implements RepositoryBackend {
  readonly kind = "remote" as const;
  readonly access: RepositoryAccess;
  readonly capabilities: RepositoryCapabilities;

  private readonly fetcher: typeof fetch;
  private readonly origin?: string;
  private readonly pageUrl?: string;
  private readonly preferOpfs?: boolean;
  private readonly getDirectory?: OpfsDirectoryProvider;
  private readonly providedStore?: ClientPublicationStore;

  constructor(
    readonly id: string,
    readonly name = id,
    options?: RemoteRepositoryOptions,
  ) {
    this.access = options?.access ?? "read";
    const writable = this.access === "write" || this.access === "admin";
    this.capabilities = {
      write: writable,
      delete: writable,
      history: true,
      sync: true,
      watch: false,
    };
    const fetcher = options?.fetcher ?? fetch;
    this.fetcher = (input, init) => fetcher(input, init);
    if (options?.origin !== undefined) this.origin = options.origin;
    if (options?.pageUrl !== undefined) this.pageUrl = options.pageUrl;
    if (options?.preferOpfs !== undefined) this.preferOpfs = options.preferOpfs;
    if (options?.getDirectory !== undefined)
      this.getDirectory = options.getDirectory;
    if (options?.store !== undefined) this.providedStore = options.store;
  }

  private async openStore(): Promise<{
    store: ClientPublicationStore;
    owned: boolean;
  }> {
    if (this.providedStore) {
      return { store: this.providedStore, owned: false };
    }
    const store = await createPublicationStore(this.id, {
      ...(this.preferOpfs !== undefined ? { preferOpfs: this.preferOpfs } : {}),
      ...(this.getDirectory !== undefined
        ? { getDirectory: this.getDirectory }
        : {}),
    });
    return { store, owned: true };
  }

  private async withStore<T>(
    run: (store: ClientPublicationStore) => Promise<T>,
  ): Promise<T> {
    const { store, owned } = await this.openStore();
    try {
      return await run(store);
    } finally {
      if (owned) {
        await store.close().catch(() => {});
      }
    }
  }

  async list(): Promise<RepositoryEntry[]> {
    return this.withStore(async (store) => {
      const paths = await store.list();
      return paths.sort((a, b) => a.localeCompare(b)).map((path) => ({ path }));
    });
  }

  async read(rawPath: string): Promise<Uint8Array> {
    const path = normalizeRepositoryPath(rawPath);
    let response: Response | undefined;
    try {
      response = await this.fetcher(libraryFileUrl(this.id, path), {
        cache: "no-store",
      });
    } catch {
      // Fall back to offline cache when server is unreachable.
    }
    if (response) {
      if (response.ok) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        const version = commitFromEtag(response.headers.get("ETag"));
        await this.withStore(async (store) => {
          await store.put(path, bytes, sha256(bytes), version);
          if (version) await store.putSnapshot(version, path, bytes);
        }).catch(() => {});
        return bytes;
      }
      if (response.status === 401 || response.status === 403) {
        throw new RepositoryAccessError(
          response.status,
          `Access denied (${response.status}): ${this.id}/${path}`,
        );
      }
      throw new Error(`Read failed (${response.status}): ${this.id}/${path}`);
    }
    return this.withStore(async (store) => {
      const cached = await store.get(path);
      if (!cached) throw new Error(`File not found: ${this.id}/${path}`);
      return new Uint8Array(cached.bytes);
    });
  }

  async readText(path: string): Promise<string> {
    return toText(await this.read(path));
  }

  async readAt(version: string, rawPath: string): Promise<Uint8Array> {
    const path = normalizeRepositoryPath(rawPath);
    return this.withStore(async (store) => {
      const cached = await store.getSnapshot(version, path);
      if (cached) return new Uint8Array(cached);
      const response = await this.fetcher(
        librarySnapshotUrl(this.id, version, path),
        { cache: "no-store" },
      );
      if (response.status === 401 || response.status === 403) {
        throw new RepositoryAccessError(
          response.status,
          `Access denied (${response.status}): ${this.id}@${version}/${path}`,
        );
      }
      if (!response.ok) {
        throw new Error(
          `Snapshot not found (${response.status}): ${this.id}@${version}/${path}`,
        );
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      await store.putSnapshot(version, path, bytes).catch(() => {});
      return bytes;
    });
  }

  async exists(rawPath: string): Promise<boolean> {
    const path = normalizeRepositoryPath(rawPath);
    const inCache = await this.withStore(
      async (store) => (await store.get(path)) !== undefined,
    );
    if (inCache) return true;
    try {
      const response = await this.fetcher(libraryFileUrl(this.id, path), {
        method: "HEAD",
        cache: "no-store",
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async head(): Promise<string | undefined> {
    return this.withStore((store) => store.getMeta("head"));
  }

  async sync(headHint?: string): Promise<void> {
    const resolvedOrigin =
      this.origin ??
      (typeof window !== "undefined" ? window.location.origin : "");
    await this.withStore((store) =>
      syncLibraryPublication(
        { name: this.id, ...(headHint ? { head: headHint } : {}) },
        store,
        resolvedOrigin,
        this.fetcher,
        this.pageUrl ? { pageUrl: this.pageUrl } : undefined,
      ),
    );
  }

  async write(
    changes: readonly RepositoryFileChange[],
    options?: string | RepositoryWriteOptions,
  ): Promise<RepositoryWriteResult> {
    const opts = normalizeWriteOptions(options);
    let currentHead = opts.expectedHead;
    for (const change of changes) {
      const path = normalizeRepositoryPath(change.path);
      const headers: Record<string, string> = currentHead
        ? { "X-Base-Commit": currentHead }
        : {};
      if ("delete" in change) {
        const response = await this.fetcher(libraryFileUrl(this.id, path), {
          method: "DELETE",
          headers,
        });
        if (response.status === 409) throw new RepositoryConflictError();
        if (response.status === 401 || response.status === 403) {
          throw new RepositoryAccessError(response.status);
        }
        if (!response.ok) {
          throw new Error(`Delete failed (${response.status}): ${path}`);
        }
        const nextHead = await writeResponseCommit(response);
        if (nextHead) currentHead = nextHead;
        await this.withStore((store) => store.delete(path)).catch(() => {});
      } else {
        const bytes = toBytes(change.content);
        const body = bytes.slice().buffer as ArrayBuffer;
        const response = await this.fetcher(libraryFileUrl(this.id, path), {
          method: "PUT",
          headers,
          body,
        });
        if (response.status === 409) throw new RepositoryConflictError();
        if (response.status === 401 || response.status === 403) {
          throw new RepositoryAccessError(response.status);
        }
        if (!response.ok) {
          throw new Error(`Write failed (${response.status}): ${path}`);
        }
        const nextHead = await writeResponseCommit(response);
        if (nextHead) currentHead = nextHead;
        await this.withStore(async (store) => {
          const version =
            nextHead && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(nextHead)
              ? nextHead
              : undefined;
          await store.put(path, bytes, sha256(bytes), version);
          if (version) await store.putSnapshot(version, path, bytes);
        }).catch(() => {});
      }
    }
    return currentHead ? { head: currentHead } : {};
  }

  async delete(
    path: string,
    options?: string | RepositoryWriteOptions,
  ): Promise<RepositoryWriteResult> {
    return this.write([{ path, delete: true }], options);
  }
}

export class RepositoryRegistry {
  constructor(
    private readonly local: LocalRepositoryManager = localRepositories,
  ) {}

  async init(): Promise<void> {
    await this.local.init();
  }

  isLocal(id: string | undefined): boolean {
    return isLocalLibraryId(id);
  }

  getRemote(id: string, options?: RemoteRepositoryOptions): RemoteRepository {
    return new RemoteRepository(id, id, options);
  }

  async get(
    id: string,
    options?: RemoteRepositoryOptions,
  ): Promise<RepositoryBackend | undefined> {
    if (isLocalLibraryId(id)) {
      await this.local.init();
      return this.local.get(id);
    }
    return this.getRemote(id, options);
  }
}

export const repositories = new RepositoryRegistry();
