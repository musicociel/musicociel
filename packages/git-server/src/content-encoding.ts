import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export type ContentEncoding = "br" | "gzip";

export function negotiateContentEncoding(
  header: string | undefined,
): ContentEncoding | undefined {
  if (!header) return undefined;
  let brotliQuality = 0;
  let gzipQuality = 0;
  let wildcardQuality = 0;
  let brotliSpecified = false;
  let gzipSpecified = false;
  for (const item of header.split(",")) {
    const [encoding, ...parameters] = item.trim().split(";");
    const qualityParameter = parameters
      .map((parameter) => parameter.trim())
      .find((parameter) => parameter.startsWith("q="));
    const quality = qualityParameter
      ? Number.parseFloat(qualityParameter.slice(2))
      : 1;
    if (!Number.isFinite(quality)) continue;
    const normalized = encoding?.trim().toLowerCase();
    if (normalized === "br") {
      brotliSpecified = true;
      brotliQuality = Math.max(brotliQuality, quality);
    }
    if (normalized === "gzip") {
      gzipSpecified = true;
      gzipQuality = Math.max(gzipQuality, quality);
    }
    if (normalized === "*")
      wildcardQuality = Math.max(wildcardQuality, quality);
  }
  if (!brotliSpecified) brotliQuality = wildcardQuality;
  if (!gzipSpecified) gzipQuality = wildcardQuality;
  if (brotliQuality <= 0 && gzipQuality <= 0) return undefined;
  return brotliQuality >= gzipQuality ? "br" : "gzip";
}

export async function compressContent(
  content: Uint8Array | string,
  encoding: ContentEncoding,
): Promise<Buffer> {
  return encoding === "br"
    ? brotliCompressAsync(content, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
        },
      })
    : gzipAsync(content);
}
