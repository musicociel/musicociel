import type { Publication } from "./index.js";
import { sha256 } from "./sha256.js";
export { sha256 };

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

export async function syncPublication(options: {
  fetch: typeof fetch;
  baseUrl: string;
  store: PublicationStore;
  includeLfs?: boolean;
}): Promise<{ downloaded: string[]; deleted: string[]; version: string }> {
  const fetcher = options.fetch;
  const manifestBase = options.baseUrl.endsWith("/")
    ? options.baseUrl
    : `${options.baseUrl}/`;
  const manifestUrl = new URL("publication.json", manifestBase);
  const response = await fetcher(manifestUrl);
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
  const downloaded: string[] = [];
  const deleted: string[] = [];
  const staged: Array<{ path: string; bytes: Uint8Array; sha256: string }> = [];
  const unchanged: Array<{ path: string; bytes: Uint8Array; sha256: string }> =
    [];
  for (const file of filesToSync) {
    const existing = await options.store.get(file.path);
    if (existing?.sha256 === file.sha256) {
      if (existing.version !== publication.version)
        unchanged.push({
          path: file.path,
          bytes: existing.bytes,
          sha256: existing.sha256,
        });
      continue;
    }
    const encodedPath = file.path.split("/").map(encodeURIComponent).join("/");
    const fileUrl = new URL(
      `${publicationBase}${encodedPath}`,
      finalManifestUrl,
    );
    if (fileUrl.origin !== finalManifestUrl.origin)
      throw new Error("Invalid publication manifest");
    const fileResponse = await fetcher(fileUrl);
    if (!fileResponse.ok)
      throw new Error(
        `Could not fetch ${file.path}: HTTP ${fileResponse.status}`,
      );
    const bytes = new Uint8Array(await fileResponse.arrayBuffer());
    if (
      bytes.byteLength !== file.size ||
      (await digestSha256(bytes)) !== file.sha256
    )
      throw new Error(`Integrity check failed for ${file.path}`);
    staged.push({ path: file.path, bytes, sha256: file.sha256 });
    downloaded.push(file.path);
  }
  for (const file of [...unchanged, ...staged])
    await options.store.put(
      file.path,
      file.bytes,
      file.sha256,
      publication.version,
    );
  for (const path of await options.store.list()) {
    if (!available.has(path)) {
      await options.store.delete(path);
      deleted.push(path);
    }
  }
  await options.store.putMeta("publicationVersion", publication.version);
  return { downloaded, deleted, version: publication.version };
}
