import { gotoApp, expectAppUrl } from "./helpers.js";
import { createServer } from "node:http";
import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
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
  ".yml": "text/yaml; charset=utf-8",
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
  const sourceDir = await mkdtemp(join(tmpdir(), "musicociel-e2e-static-src-"));
  await copyFile(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "fixtures/songs/amazing-grace.cho",
    ),
    join(sourceDir, "amazing-grace.cho"),
  );

  await publishSite({
    sources: [{ dir: sourceDir, name: "demo" }],
    outDir,
  });

  const failedRequests: string[] = [];
  const apiRequests: string[] = [];
  const uiResponses: number[] = [];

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
    if (url.endsWith("/ui.json")) uiResponses.push(response.status());
    if (response.status() >= 400 && !url.endsWith("/ui.json")) {
      failedRequests.push(`${response.status()} ${url}`);
    }
  });

  const staticBaseUrl = `http://127.0.0.1:${port}/musicociel/`;

  try {
    await gotoApp(page, staticBaseUrl);
    await expect(page.locator("header h1")).toHaveText("Musicociel");

    await gotoApp(page, `${staticBaseUrl}#/about`);
    await expect(
      page.getByText("This instance is statically hosted.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("This instance uses the Musicociel server.", {
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /Open app\.musicociel\.fr/u }),
    ).toBeVisible();

    await gotoApp(page, staticBaseUrl);
    await page.getByRole("link", { name: "demo", exact: true }).click();

    await page
      .getByRole("link", { name: /amazing-grace\.cho/i })
      .first()
      .click();
    await expectAppUrl(page, /#\/lib\/demo\/song\/amazing-grace\.cho$/);
    await expect(
      page.getByRole("heading", { name: "Amazing Grace" }),
    ).toBeVisible();
    await expect(page.locator("header h1")).not.toHaveText("Libraries");
    await expect(
      page.locator(".song-line").filter({ hasText: "grace! how" }),
    ).toBeVisible();

    expect(uiResponses.length).toBeGreaterThan(0);
    expect(uiResponses.every((status) => status === 200)).toBe(true);
    expect(await readFile(join(outDir, "ui.json"), "utf8")).toContain(
      "publications.json",
    );
    expect(apiRequests).toEqual([]);
    expect(failedRequests).toEqual([]);

    await rm(join(outDir, "ui.json"), { force: true });
    await page.goto(`${staticBaseUrl}?reload-ui-config`);
    await expect(
      page.getByRole("link", { name: "demo", exact: true }),
    ).toBeVisible();
    expect(uiResponses).toContain(404);
    expect(uiResponses.some((status) => status === 200)).toBe(true);
    expect(apiRequests).toEqual([]);
    expect(failedRequests).toEqual([]);
  } finally {
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
    await rm(outDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});
