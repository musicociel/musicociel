import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, stat, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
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
  const baseUrl = options.baseUrl.replace(/\/+$/u, "");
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
        await store.writeStream(req, {
          expectedOid: oid,
          ...(expectedSize !== undefined ? { expectedSize } : {}),
          maxBytes,
        });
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
