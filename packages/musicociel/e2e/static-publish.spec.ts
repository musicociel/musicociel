import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { publishSite } from "../src/server/publish.js";

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".cho": "text/plain; charset=utf-8",
  ".musicociel": "text/plain; charset=utf-8",
};

test("published static site works under a subpath with hash routing and no server", async ({
  page,
}) => {
  const outDir = await mkdtemp(join(tmpdir(), "musicociel-e2e-static-"));
  const demoDir = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../deploy/demo-library",
  );

  await publishSite({
    sources: [{ dir: demoDir, name: "demo" }],
    outDir,
  });

  const failedRequests: string[] = [];
  const apiRequests: string[] = [];

  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const prefix = "/musicociel/";
    if (!pathname.startsWith(prefix)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    let rel = pathname.slice(prefix.length);
    if (!rel || rel.endsWith("/")) rel += "index.html";
    const fullPath = join(outDir, ...rel.split("/").map(decodeURIComponent));
    try {
      const info = await stat(fullPath);
      if (!info.isFile()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const bytes = await readFile(fullPath);
      res.writeHead(200, {
        "Content-Type":
          mimeTypes[extname(fullPath)] ?? "application/octet-stream",
      });
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  });

  await new Promise<void>((resolveListen) =>
    server.listen(0, "127.0.0.1", () => resolveListen()),
  );
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  page.on("response", (response) => {
    const url = response.url();
    if (url.includes("/api/")) apiRequests.push(url);
    if (response.status() >= 400 && !url.endsWith("/server.json")) {
      failedRequests.push(`${response.status()} ${url}`);
    }
  });

  try {
    await page.goto(`http://127.0.0.1:${port}/musicociel/`);
    await expect(page.getByText("Amazing Grace")).toBeVisible();

    await page
      .getByRole("link", { name: /Amazing Grace/i })
      .first()
      .click();
    await expect(page).toHaveURL(/#\/lib\/demo\/song\/amazing-grace\.cho$/);
    await expect(
      page.getByRole("heading", { name: "Amazing Grace" }),
    ).toBeVisible();
    await expect(
      page.locator(".song-line").filter({ hasText: "That saved a wretch" }),
    ).toBeVisible();

    expect(apiRequests).toEqual([]);
    expect(failedRequests).toEqual([]);
  } finally {
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
    await rm(outDir, { recursive: true, force: true });
  }
});
