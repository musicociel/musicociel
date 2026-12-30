import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BODY_TOO_LARGE_HEADERS, readJsonBody } from "../src/json-body.js";

const server = createServer((req, res) => {
  void readJsonBody(req, 1024).then((body) => {
    const status = body === "too_large" ? 413 : body === "invalid" ? 400 : 200;
    res.writeHead(status, body === "too_large" ? BODY_TOO_LARGE_HEADERS : {});
    res.end(JSON.stringify(body));
  });
});

beforeAll(
  () =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    }),
);

afterAll(
  () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
);

function baseUrl(): string {
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Test server is not listening");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

describe("readJsonBody", () => {
  it("reads a JSON object", async () => {
    const response = await fetch(baseUrl(), {
      method: "POST",
      body: JSON.stringify({ value: "ok" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ value: "ok" });
  });

  it("treats an empty or whitespace body as an empty object", async () => {
    for (const body of ["", " \n\t "]) {
      const response = await fetch(baseUrl(), { method: "POST", body });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({});
    }
  });

  it("rejects invalid JSON and arrays", async () => {
    for (const body of ["{", "[]"]) {
      const response = await fetch(baseUrl(), { method: "POST", body });
      expect(response.status).toBe(400);
      expect(await response.json()).toBe("invalid");
    }
  });

  it("responds to an oversized request before the client ends it", async () => {
    const response = await new Promise<{
      status: number | undefined;
      connection: string | undefined;
      body: string;
    }>((resolve, reject) => {
      const req = request(
        baseUrl(),
        { method: "POST", headers: { "Content-Type": "application/json" } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              connection: res.headers.connection,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
      req.on("error", reject);
      req.write(Buffer.alloc(2048, 0x20));
    });

    expect(response.status).toBe(413);
    expect(response.connection).toBe("close");
    expect(JSON.parse(response.body)).toBe("too_large");
  });

  it("returns 413 rather than resetting a 10 MiB fetch request", async () => {
    const response = await fetch(baseUrl(), {
      method: "POST",
      body: Buffer.alloc(10 * 1024 * 1024, 0x20),
    });
    expect(response.status).toBe(413);
    expect(response.headers.get("connection")).toBe("close");
    expect(await response.json()).toBe("too_large");
  });
});
