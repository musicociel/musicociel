import type { IncomingMessage } from "node:http";

export const JSON_BODY_LIMIT = 16 * 1024;
export const BODY_TOO_LARGE_HEADERS = { Connection: "close" } as const;
export type JsonBodyResult =
  Record<string, unknown> | "too_large" | "invalid" | "aborted";

/** Pausing lets the caller send a 413; destroying the request resets the client. */
export function readJsonBody(
  req: IncomingMessage,
  maxBytes = JSON_BODY_LIMIT,
): Promise<JsonBodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (result: JsonBodyResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.off("data", onData);
        chunks.length = 0;
        req.pause();
        finish("too_large");
        return;
      }
      chunks.push(buf);
    };
    req.on("data", onData);
    req.on("aborted", () => finish("aborted"));
    req.on("error", () => finish("aborted"));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        finish({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          finish("invalid");
          return;
        }
        finish(parsed as Record<string, unknown>);
      } catch {
        finish("invalid");
      }
    });
  });
}
