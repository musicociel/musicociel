import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SECURITY_TOKEN_BYTES } from "./security-tokens.js";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const VERSION_PREFIX = "v1";

export interface CookieSigner {
  sign(purpose: string, payload: string): string;
  verify(purpose: string, signed: string): string | undefined;
  signJson(purpose: string, data: unknown): string;
  verifyJson<T>(purpose: string, signed: string): T | undefined;
}

function hmacTag(key: Buffer, purpose: string, payload: string): Buffer {
  return createHmac("sha256", key).update(`${purpose}\0${payload}`).digest();
}

export function createCookieSigner(secret: Buffer): CookieSigner {
  if (secret.length < 16) {
    throw new Error("Cookie signing secret must be at least 16 bytes");
  }
  const key = Buffer.from(secret);

  function sign(purpose: string, payload: string): string {
    const sig = hmacTag(key, purpose, payload).toString("base64url");
    return `${VERSION_PREFIX}.${payload}.${sig}`;
  }

  function verify(purpose: string, signed: string): string | undefined {
    if (!signed.startsWith(`${VERSION_PREFIX}.`)) return undefined;
    const lastDot = signed.lastIndexOf(".");
    if (lastDot <= VERSION_PREFIX.length) return undefined;
    const payload = signed.slice(VERSION_PREFIX.length + 1, lastDot);
    const sigStr = signed.slice(lastDot + 1);
    if (!payload || !sigStr) return undefined;
    let provided: Buffer;
    try {
      provided = Buffer.from(sigStr, "base64url");
    } catch {
      return undefined;
    }
    const expected = hmacTag(key, purpose, payload);
    if (provided.length !== expected.length) return undefined;
    if (!timingSafeEqual(provided, expected)) return undefined;
    return payload;
  }

  function signJson(purpose: string, data: unknown): string {
    const encoded = Buffer.from(JSON.stringify(data), "utf8").toString(
      "base64url",
    );
    return sign(purpose, encoded);
  }

  function verifyJson<T>(purpose: string, signed: string): T | undefined {
    const encoded = verify(purpose, signed);
    if (!encoded) return undefined;
    try {
      const json = Buffer.from(encoded, "base64url").toString("utf8");
      return JSON.parse(json) as T;
    } catch {
      return undefined;
    }
  }

  return { sign, verify, signJson, verifyJson };
}

/** A configured `secretFile` must exist; the default one is created when missing. */
export async function loadOrCreateCookieSecret(
  dataDir: string,
  secretFile?: string,
): Promise<Buffer> {
  if (secretFile) {
    const hex = await readFile(secretFile, "utf8");
    if (!/^[0-9a-f]{64,}$/iu.test(hex) || hex.length % 2 !== 0) {
      throw new Error(
        `Cookie secret file "${secretFile}" must contain only a hex string of at least 32 bytes (64 hex chars), without a newline`,
      );
    }
    return Buffer.from(hex, "hex");
  }
  const filePath = join(dataDir, "cookie-secret");
  try {
    const raw = await readFile(filePath, "utf8");
    const buf = Buffer.from(raw, "hex");
    if (buf.length >= 32) return buf;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const secret = randomBytes(SECURITY_TOKEN_BYTES);
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, secret.toString("hex"), {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(tmp, filePath);
  return secret;
}
