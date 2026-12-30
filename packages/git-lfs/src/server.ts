import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, stat, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { isLfsOid, LFS_MEDIA_TYPE, type LfsPointer } from "./index.js";

export {
  ensureGitattributesLfs,
  formatLfsPointer,
  isLfsOid,
  LFS_MAX_POINTER_BYTES,
  LFS_MEDIA_TYPE,
  LFS_POINTER_VERSION,
  parseLfsPointer,
  type LfsPointer,
} from "./index.js";

export const DEFAULT_MAX_LFS_OBJECT_BYTES = 100 * 1024 * 1024;
const MAX_BATCH_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BATCH_OBJECTS = 1000;

export class LfsObjectTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`LFS object exceeds maximum allowed size of ${maxBytes} bytes`);
    this.name = "LfsObjectTooLargeError";
  }
}

export class LfsIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LfsIntegrityError";
  }
}

export interface LfsWriteOptions {
  expectedOid?: string;
  expectedSize?: number;
  maxBytes?: number;
}

export interface LfsServeOptions {
  contentType?: string;
  cacheControl?: string;
}

export interface LfsStore {
  readonly dir: string;
  readonly maxObjectBytes: number;
  has(oid: string): Promise<boolean>;
  stat(oid: string): Promise<LfsPointer | undefined>;
  pathFor(oid: string): string;
  writeStream(
    stream: AsyncIterable<Buffer | Uint8Array>,
    options?: LfsWriteOptions,
  ): Promise<LfsPointer>;
  writeBuffer(
    bytes: Uint8Array,
    options?: LfsWriteOptions,
  ): Promise<LfsPointer>;
  serveObject(
    oid: string,
    req: IncomingMessage,
    res: ServerResponse,
    options?: LfsServeOptions,
  ): Promise<boolean>;
}

export interface LfsHttpOptions {
  subPath: string;
  baseUrl: string;
  canDownload: boolean;
  canUpload: boolean;
  unauthorizedOnDenied?: boolean;
  maxObjectBytes?: number;
  onUploadComplete?: (pointer: LfsPointer) => void | Promise<void>;
}

export interface LfsRemoteSyncOptions {
  remoteUrl: string;
  authorization?: string;
  concurrency?: number;
  signal?: AbortSignal;
}

export interface LfsSyncFailure {
  oid: string;
  message: string;
}

export interface LfsSyncResult {
  transferred: number;
  skipped: number;
  failed: LfsSyncFailure[];
}

function parseByteRange(
  header: string,
  totalSize: number,
): { start: number; end: number } | "unsatisfiable" | undefined {
  const trimmed = header.trim();
  if (!trimmed.startsWith("bytes=")) return undefined;
  const spec = trimmed.slice("bytes=".length).trim();
  if (!spec || spec.includes(",")) return undefined;
  const dash = spec.indexOf("-");
  if (dash < 0) return undefined;
  const startText = spec.slice(0, dash).trim();
  const endText = spec.slice(dash + 1).trim();
  if (!startText && !endText) return "unsatisfiable";
  if (totalSize === 0) return "unsatisfiable";

  if (!startText) {
    if (!/^\d+$/u.test(endText)) return "unsatisfiable";
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "unsatisfiable";
    const start = Math.max(0, totalSize - suffix);
    return { start, end: totalSize - 1 };
  }

  if (!/^\d+$/u.test(startText)) return "unsatisfiable";
  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return "unsatisfiable";
  }
  if (!endText) {
    return { start, end: totalSize - 1 };
  }
  if (!/^\d+$/u.test(endText)) return "unsatisfiable";
  const requestedEnd = Number(endText);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return "unsatisfiable";
  }
  return { start, end: Math.min(requestedEnd, totalSize - 1) };
}

export async function openLfsStore(
  dir: string,
  options: { maxObjectBytes?: number } = {},
): Promise<LfsStore> {
  const rootDir = resolve(dir);
  const tmpDir = join(rootDir, ".tmp");
  const maxObjectBytes =
    options.maxObjectBytes !== undefined &&
    Number.isSafeInteger(options.maxObjectBytes) &&
    options.maxObjectBytes > 0
      ? options.maxObjectBytes
      : DEFAULT_MAX_LFS_OBJECT_BYTES;
  await mkdir(tmpDir, { recursive: true });

  function pathFor(oid: string): string {
    if (!isLfsOid(oid)) {
      throw new Error("Invalid LFS object id");
    }
    return join(rootDir, oid);
  }

  async function statObject(oid: string): Promise<LfsPointer | undefined> {
    if (!isLfsOid(oid)) return undefined;
    try {
      const info = await stat(join(rootDir, oid));
      if (!info.isFile()) return undefined;
      return { oid, size: info.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async function writeStream(
    stream: AsyncIterable<Buffer | Uint8Array>,
    writeOptions: LfsWriteOptions = {},
  ): Promise<LfsPointer> {
    const limit = writeOptions.maxBytes ?? maxObjectBytes;
    if (
      writeOptions.expectedOid !== undefined &&
      !isLfsOid(writeOptions.expectedOid)
    ) {
      throw new LfsIntegrityError("Invalid expected LFS object id");
    }
    if (
      writeOptions.expectedSize !== undefined &&
      (!Number.isSafeInteger(writeOptions.expectedSize) ||
        writeOptions.expectedSize < 0)
    ) {
      throw new LfsIntegrityError("Invalid expected LFS object size");
    }
    if (
      writeOptions.expectedSize !== undefined &&
      writeOptions.expectedSize > limit
    ) {
      throw new LfsObjectTooLargeError(limit);
    }

    await mkdir(tmpDir, { recursive: true });
    const tempPath = join(
      tmpDir,
      `${process.pid}-${randomBytes(12).toString("hex")}`,
    );
    const handle = await open(tempPath, "wx", 0o644);
    const hash = createHash("sha256");
    let size = 0;

    try {
      for await (const raw of stream) {
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        size += chunk.byteLength;
        if (size > limit) {
          throw new LfsObjectTooLargeError(limit);
        }
        hash.update(chunk);
        await handle.write(chunk);
      }
      await handle.close();

      const oid = hash.digest("hex");
      if (
        writeOptions.expectedSize !== undefined &&
        size !== writeOptions.expectedSize
      ) {
        throw new LfsIntegrityError(
          `LFS object size mismatch: expected ${writeOptions.expectedSize}, got ${size}`,
        );
      }
      if (
        writeOptions.expectedOid !== undefined &&
        oid !== writeOptions.expectedOid
      ) {
        throw new LfsIntegrityError(
          `LFS object hash mismatch: expected ${writeOptions.expectedOid}, got ${oid}`,
        );
      }

      const targetPath = pathFor(oid);
      const existing = await statObject(oid);
      if (existing && existing.size === size) {
        await unlink(tempPath).catch(() => undefined);
      } else {
        await rename(tempPath, targetPath);
      }
      return { oid, size };
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }

  async function writeBuffer(
    bytes: Uint8Array,
    writeOptions: LfsWriteOptions = {},
  ): Promise<LfsPointer> {
    async function* singleChunk(): AsyncGenerator<Uint8Array> {
      yield bytes;
    }
    return writeStream(singleChunk(), writeOptions);
  }

  async function serveObject(
    oid: string,
    req: IncomingMessage,
    res: ServerResponse,
    serveOptions: LfsServeOptions = {},
  ): Promise<boolean> {
    const info = await statObject(oid);
    if (!info) return false;

    const etag = `"sha256:${oid}"`;
    const cacheControl =
      serveOptions.cacheControl ?? "private, max-age=31536000, immutable";
    const contentType = serveOptions.contentType ?? "application/octet-stream";

    if (req.headers["if-none-match"] === etag) {
      res
        .writeHead(304, {
          ETag: etag,
          "Cache-Control": cacheControl,
          "Accept-Ranges": "bytes",
          "X-Content-Type-Options": "nosniff",
        })
        .end();
      return true;
    }

    const rangeHeader = req.headers.range;
    const range =
      typeof rangeHeader === "string"
        ? parseByteRange(rangeHeader, info.size)
        : undefined;

    if (range === "unsatisfiable") {
      res
        .writeHead(416, {
          "Content-Range": `bytes */${info.size}`,
          "Accept-Ranges": "bytes",
          "X-Content-Type-Options": "nosniff",
        })
        .end();
      return true;
    }

    const headers: Record<string, string | number> = {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      ETag: etag,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    };

    let status = 200;
    let start = 0;
    let end = info.size - 1;
    if (range) {
      status = 206;
      start = range.start;
      end = range.end;
      headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
      headers["Content-Length"] = end - start + 1;
    } else {
      headers["Content-Length"] = info.size;
    }

    res.writeHead(status, headers);
    if (req.method === "HEAD" || info.size === 0) {
      res.end();
      return true;
    }

    const fileStream = createReadStream(pathFor(oid), { start, end });
    await new Promise<void>((resolveStream, rejectStream) => {
      const cleanup = () => {
        res.off("close", onClose);
        fileStream.off("error", onError);
        res.off("finish", onFinish);
      };
      const onClose = () => {
        if (!res.writableEnded) fileStream.destroy();
        cleanup();
        resolveStream();
      };
      const onFinish = () => {
        cleanup();
        resolveStream();
      };
      const onError = (err: Error) => {
        cleanup();
        if (!res.writableEnded && !res.destroyed) res.destroy(err);
        rejectStream(err);
      };
      res.once("close", onClose);
      res.once("finish", onFinish);
      fileStream.once("error", onError);
      fileStream.pipe(res);
    });
    return true;
  }

  return {
    dir: rootDir,
    maxObjectBytes,
    async has(oid: string) {
      return (await statObject(oid)) !== undefined;
    },
    stat: statObject,
    pathFor,
    writeStream,
    writeBuffer,
    serveObject,
  };
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_BATCH_BODY_BYTES,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const raw of req) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new LfsObjectTooLargeError(maxBytes);
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(text);
}

function writeLfsJson(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": LFS_MEDIA_TYPE,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function writeLfsDenied(
  res: ServerResponse,
  unauthorized: boolean | undefined,
): void {
  if (unauthorized) {
    res.writeHead(401, {
      "WWW-Authenticate": 'Basic realm="Musicociel"',
      "Content-Type": LFS_MEDIA_TYPE,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify({ message: "Unauthorized" }));
    return;
  }
  writeLfsJson(res, 403, { message: "Forbidden" });
}

export async function handleLfsHttp(
  store: LfsStore,
  req: IncomingMessage,
  res: ServerResponse,
  options: LfsHttpOptions,
): Promise<boolean> {
  const subPath = options.subPath.replace(/^\/+/u, "");
  const baseUrl = options.baseUrl.replace(/(?<!\/)\/+$/u, "");
  const maxBytes = options.maxObjectBytes ?? store.maxObjectBytes;

  if (!options.canDownload && !options.canUpload) {
    writeLfsDenied(res, options.unauthorizedOnDenied);
    return true;
  }

  if (req.method === "POST" && subPath === "objects/batch") {
    let payload: unknown;
    try {
      payload = await readJsonBody(req);
    } catch (error) {
      if (error instanceof LfsObjectTooLargeError) {
        writeLfsJson(res, 413, { message: "Request body too large" });
        return true;
      }
      writeLfsJson(res, 400, { message: "Invalid JSON request body" });
      return true;
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      writeLfsJson(res, 422, { message: "Invalid batch request" });
      return true;
    }
    const body = payload as Record<string, unknown>;
    const operation = body.operation;
    if (operation !== "download" && operation !== "upload") {
      writeLfsJson(res, 422, { message: "Unsupported LFS operation" });
      return true;
    }
    if (operation === "download" && !options.canDownload) {
      writeLfsDenied(res, options.unauthorizedOnDenied);
      return true;
    }
    if (operation === "upload" && !options.canUpload) {
      writeLfsDenied(res, options.unauthorizedOnDenied);
      return true;
    }
    if (
      body.transfers !== undefined &&
      (!Array.isArray(body.transfers) || !body.transfers.includes("basic"))
    ) {
      writeLfsJson(res, 422, { message: "Only basic transfer is supported" });
      return true;
    }
    if (
      !Array.isArray(body.objects) ||
      body.objects.length > MAX_BATCH_OBJECTS
    ) {
      writeLfsJson(res, 422, { message: "Invalid objects list" });
      return true;
    }

    const authHeader =
      typeof req.headers.authorization === "string" &&
      req.headers.authorization.trim()
        ? { Authorization: req.headers.authorization }
        : undefined;

    const responseObjects: Array<Record<string, unknown>> = [];
    for (const rawObject of body.objects) {
      if (
        !rawObject ||
        typeof rawObject !== "object" ||
        Array.isArray(rawObject)
      ) {
        responseObjects.push({
          oid: "",
          size: 0,
          error: { code: 422, message: "Invalid object entry" },
        });
        continue;
      }
      const item = rawObject as Record<string, unknown>;
      const oid = typeof item.oid === "string" ? item.oid : "";
      const size = typeof item.size === "number" ? item.size : -1;
      if (!isLfsOid(oid) || !Number.isSafeInteger(size) || size < 0) {
        responseObjects.push({
          oid,
          size: Number.isFinite(size) ? size : 0,
          error: { code: 422, message: "Invalid object oid or size" },
        });
        continue;
      }

      const existing = await store.stat(oid);
      if (operation === "download") {
        if (!existing) {
          responseObjects.push({
            oid,
            size,
            error: { code: 404, message: "Object does not exist" },
          });
          continue;
        }
        responseObjects.push({
          oid,
          size: existing.size,
          authenticated: true,
          actions: {
            download: {
              href: `${baseUrl}/objects/${oid}`,
              ...(authHeader ? { header: authHeader } : {}),
            },
          },
        });
      } else {
        if (size > maxBytes) {
          responseObjects.push({
            oid,
            size,
            error: {
              code: 422,
              message: `Object exceeds maximum allowed size of ${maxBytes} bytes`,
            },
          });
          continue;
        }
        if (existing && existing.size === size) {
          responseObjects.push({
            oid,
            size,
            authenticated: true,
          });
          continue;
        }
        responseObjects.push({
          oid,
          size,
          authenticated: true,
          actions: {
            upload: {
              href: `${baseUrl}/objects/${oid}`,
              ...(authHeader ? { header: authHeader } : {}),
            },
            verify: {
              href: `${baseUrl}/objects/verify`,
              ...(authHeader ? { header: authHeader } : {}),
            },
          },
        });
      }
    }

    writeLfsJson(res, 200, {
      transfer: "basic",
      objects: responseObjects,
    });
    return true;
  }

  if (req.method === "POST" && subPath === "objects/verify") {
    if (!options.canUpload) {
      writeLfsDenied(res, options.unauthorizedOnDenied);
      return true;
    }
    let payload: unknown;
    try {
      payload = await readJsonBody(req, 16 * 1024);
    } catch {
      writeLfsJson(res, 400, { message: "Invalid JSON request body" });
      return true;
    }
    const body =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const oid = typeof body.oid === "string" ? body.oid : "";
    const size = typeof body.size === "number" ? body.size : -1;
    if (!isLfsOid(oid) || !Number.isSafeInteger(size) || size < 0) {
      writeLfsJson(res, 422, { message: "Invalid object oid or size" });
      return true;
    }
    const existing = await store.stat(oid);
    if (!existing) {
      writeLfsJson(res, 404, { message: "Object does not exist" });
      return true;
    }
    if (existing.size !== size) {
      writeLfsJson(res, 422, { message: "Object size mismatch" });
      return true;
    }
    res.writeHead(200).end();
    return true;
  }

  if (subPath.startsWith("objects/")) {
    const oid = subPath.slice("objects/".length);
    if (!isLfsOid(oid)) {
      writeLfsJson(res, 400, { message: "Invalid LFS object id" });
      return true;
    }

    if (req.method === "PUT") {
      if (!options.canUpload) {
        writeLfsDenied(res, options.unauthorizedOnDenied);
        return true;
      }
      const rawLength = req.headers["content-length"];
      let expectedSize: number | undefined;
      if (typeof rawLength === "string" && rawLength.trim()) {
        const parsed = Number(rawLength.trim());
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          writeLfsJson(res, 400, { message: "Invalid Content-Length" });
          return true;
        }
        if (parsed > maxBytes) {
          writeLfsJson(res, 413, {
            message: "Object exceeds maximum allowed size",
          });
          return true;
        }
        expectedSize = parsed;
      }
      try {
        const pointer = await store.writeStream(req, {
          expectedOid: oid,
          ...(expectedSize !== undefined ? { expectedSize } : {}),
          maxBytes,
        });
        await options.onUploadComplete?.(pointer);
        res.writeHead(200).end();
      } catch (error) {
        if (error instanceof LfsObjectTooLargeError) {
          writeLfsJson(res, 413, { message: error.message });
        } else if (error instanceof LfsIntegrityError) {
          writeLfsJson(res, 422, { message: error.message });
        } else {
          throw error;
        }
      }
      return true;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      if (!options.canDownload) {
        writeLfsDenied(res, options.unauthorizedOnDenied);
        return true;
      }
      const served = await store.serveObject(oid, req, res);
      if (!served) {
        writeLfsJson(res, 404, { message: "Object does not exist" });
      }
      return true;
    }
  }

  return false;
}

interface LfsBatchObjectResponse {
  oid?: unknown;
  size?: unknown;
  actions?: {
    download?: { href?: unknown };
    upload?: { href?: unknown };
  };
  error?: { code?: unknown; message?: unknown };
}

function deduplicatePointers(pointers: readonly LfsPointer[]): LfsPointer[] {
  const byOid = new Map<string, LfsPointer>();
  for (const pointer of pointers) {
    if (isLfsOid(pointer.oid) && !byOid.has(pointer.oid)) {
      byOid.set(pointer.oid, pointer);
    }
  }
  return [...byOid.values()];
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (!items.length) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;
  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const item = items[nextIndex]!;
      nextIndex += 1;
      await worker(item);
    }
  }
  await Promise.all(Array.from({ length: limit }, () => runWorker()));
}

async function requestLfsBatch(
  baseUrl: string,
  operation: "download" | "upload",
  objects: readonly LfsPointer[],
  options: LfsRemoteSyncOptions,
): Promise<Map<string, LfsBatchObjectResponse>> {
  const result = new Map<string, LfsBatchObjectResponse>();
  for (let i = 0; i < objects.length; i += MAX_BATCH_OBJECTS) {
    const chunk = objects.slice(i, i + MAX_BATCH_OBJECTS);
    const headers: Record<string, string> = {
      Accept: LFS_MEDIA_TYPE,
      "Content-Type": LFS_MEDIA_TYPE,
      ...(options.authorization
        ? { Authorization: options.authorization }
        : {}),
    };
    const response = await fetch(`${baseUrl}/objects/batch`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        operation,
        transfers: ["basic"],
        objects: chunk.map(({ oid, size }) => ({ oid, size })),
      }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) {
      throw new Error(
        `LFS batch ${operation} returned HTTP ${String(response.status)}`,
      );
    }
    const payload = (await response.json()) as { objects?: unknown };
    if (!Array.isArray(payload.objects)) {
      throw new Error(`Invalid LFS batch ${operation} response`);
    }
    for (const raw of payload.objects) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const entry = raw as LfsBatchObjectResponse;
      if (typeof entry.oid === "string") {
        result.set(entry.oid, entry);
      }
    }
  }
  return result;
}

function batchErrorMessage(entry: LfsBatchObjectResponse | undefined): string {
  const message =
    typeof entry?.error?.message === "string" && entry.error.message
      ? entry.error.message
      : undefined;
  const code =
    typeof entry?.error?.code === "number"
      ? `HTTP ${String(entry.error.code)}`
      : undefined;
  return message ?? code ?? "LFS batch error";
}

export async function pushLfsObjects(
  store: Pick<LfsStore, "stat" | "pathFor">,
  pointers: readonly LfsPointer[],
  options: LfsRemoteSyncOptions,
): Promise<LfsSyncResult> {
  const unique = deduplicatePointers(pointers);
  if (!unique.length) return { transferred: 0, skipped: 0, failed: [] };

  const baseUrl = options.remoteUrl.replace(/(?<!\/)\/+$/u, "");
  const failed: LfsSyncFailure[] = [];
  const present: LfsPointer[] = [];

  for (const pointer of unique) {
    const info = await store.stat(pointer.oid);
    if (!info) {
      failed.push({ oid: pointer.oid, message: "Object missing locally" });
      continue;
    }
    if (info.size !== pointer.size) {
      failed.push({
        oid: pointer.oid,
        message: `Local object size mismatch: expected ${pointer.size}, got ${info.size}`,
      });
      continue;
    }
    present.push(pointer);
  }
  if (!present.length) return { transferred: 0, skipped: 0, failed };

  const batch = await requestLfsBatch(baseUrl, "upload", present, options);
  let skipped = 0;
  const toUpload: LfsPointer[] = [];
  for (const pointer of present) {
    const entry = batch.get(pointer.oid);
    if (!entry) {
      failed.push({
        oid: pointer.oid,
        message: "Object omitted from LFS batch response",
      });
      continue;
    }
    if (entry.error) {
      failed.push({ oid: pointer.oid, message: batchErrorMessage(entry) });
      continue;
    }
    if (!entry.actions?.upload) {
      skipped += 1;
      continue;
    }
    toUpload.push(pointer);
  }

  let transferred = 0;
  await runWithConcurrency(toUpload, options.concurrency ?? 4, async (item) => {
    const fileStream = createReadStream(store.pathFor(item.oid));
    try {
      const init: RequestInit & { duplex: "half" } = {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(item.size),
          ...(options.authorization
            ? { Authorization: options.authorization }
            : {}),
        },
        body: Readable.toWeb(fileStream) as unknown as BodyInit,
        duplex: "half",
        ...(options.signal ? { signal: options.signal } : {}),
      };
      const response = await fetch(`${baseUrl}/objects/${item.oid}`, init);
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        failed.push({
          oid: item.oid,
          message: `Upload returned HTTP ${String(response.status)}${text ? `: ${text.slice(0, 200)}` : ""}`,
        });
        return;
      }
      await response.body?.cancel().catch(() => undefined);
      transferred += 1;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      failed.push({
        oid: item.oid,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (!fileStream.destroyed) fileStream.destroy();
    }
  });

  return { transferred, skipped, failed };
}

export async function pullLfsObjects(
  store: Pick<LfsStore, "stat" | "writeStream" | "writeBuffer"> & {
    readonly maxObjectBytes?: number;
  },
  pointers: readonly LfsPointer[],
  options: LfsRemoteSyncOptions,
): Promise<LfsSyncResult> {
  const unique = deduplicatePointers(pointers);
  if (!unique.length) return { transferred: 0, skipped: 0, failed: [] };

  const baseUrl = options.remoteUrl.replace(/(?<!\/)\/+$/u, "");
  let skipped = 0;
  const failed: LfsSyncFailure[] = [];
  const missing: LfsPointer[] = [];

  for (const pointer of unique) {
    const info = await store.stat(pointer.oid);
    if (info && info.size === pointer.size) {
      skipped += 1;
    } else if (
      store.maxObjectBytes !== undefined &&
      pointer.size > store.maxObjectBytes
    ) {
      failed.push({
        oid: pointer.oid,
        message: `LFS object exceeds max size of ${store.maxObjectBytes} bytes`,
      });
    } else {
      missing.push(pointer);
    }
  }
  if (!missing.length) return { transferred: 0, skipped, failed };

  const batch = await requestLfsBatch(baseUrl, "download", missing, options);
  const toDownload: LfsPointer[] = [];
  for (const pointer of missing) {
    const entry = batch.get(pointer.oid);
    if (!entry) {
      failed.push({
        oid: pointer.oid,
        message: "Object omitted from LFS batch response",
      });
      continue;
    }
    if (entry.error) {
      failed.push({ oid: pointer.oid, message: batchErrorMessage(entry) });
      continue;
    }
    toDownload.push(pointer);
  }

  let transferred = 0;
  await runWithConcurrency(
    toDownload,
    options.concurrency ?? 4,
    async (item) => {
      let response: Response | undefined;
      try {
        response = await fetch(`${baseUrl}/objects/${item.oid}`, {
          method: "GET",
          headers: {
            ...(options.authorization
              ? { Authorization: options.authorization }
              : {}),
          },
          ...(options.signal ? { signal: options.signal } : {}),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          failed.push({
            oid: item.oid,
            message: `Download returned HTTP ${String(response.status)}`,
          });
          return;
        }
        if (!response.body) {
          if (item.size === 0) {
            await store.writeBuffer(new Uint8Array(0), {
              expectedOid: item.oid,
              expectedSize: 0,
            });
            transferred += 1;
          } else {
            failed.push({ oid: item.oid, message: "Empty response body" });
          }
          return;
        }
        await store.writeStream(response.body, {
          expectedOid: item.oid,
          expectedSize: item.size,
        });
        transferred += 1;
      } catch (error) {
        await response?.body?.cancel().catch(() => undefined);
        if (options.signal?.aborted) throw error;
        failed.push({
          oid: item.oid,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  return { transferred, skipped, failed };
}
