import { gotoApp } from "./helpers.js";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "./fixtures.js";
import { appHref } from "./helpers.js";

test("home song table filters, sorts, paginates, persists columns, and fits phones", async ({
  page,
  server,
}) => {
  const libraryPath = join(dirname(server.dataDir), "library");
  const generated = join(libraryPath, "generated");
  await mkdir(generated, { recursive: true });
  for (let index = 0; index < 51; index += 1) {
    const artist = String(50 - index).padStart(2, "0");
    await writeFile(
      join(generated, `synthetic-${String(index).padStart(2, "0")}.cho`),
      `{title: Synthetic Song ${String(index).padStart(2, "0")}}\n{artist: Artist ${artist}}\n\nOriginal synthetic lyric ${index}.\n`,
    );
  }
  execFileSync("git", ["add", "generated"], { cwd: libraryPath });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Musicociel E2E",
      "-c",
      "user.email=e2e@musicociel.invalid",
      "commit",
      "--quiet",
      "-m",
      "Add synthetic song-table fixtures",
    ],
    { cwd: libraryPath },
  );

  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page, server.localUrl);
  const newSessionTrigger = page.locator('[aria-label="New session"]');
  await expect(newSessionTrigger).toBeVisible();
  await newSessionTrigger.click();
  await expect(
    page.getByRole("link", { name: "Remote session", exact: true }),
  ).toHaveAttribute("href", appHref("/session/new"));
  await expect(
    page.getByRole("link", { name: "Local session", exact: true }),
  ).toHaveAttribute("href", appHref("/session/local:new"));
  await newSessionTrigger.click();
  const table = page.getByRole("table");
  const bodyRows = table.locator("tbody tr");
  await expect(bodyRows).toHaveCount(50);
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();

  const measureColumns = () =>
    table.evaluate((element) => {
      const headers = Array.from(element.querySelectorAll("thead th"));
      const widths = Object.fromEntries(
        headers.map((header) => [
          header.querySelector("button")?.textContent?.trim() ?? "Actions",
          header.getBoundingClientRect().width,
        ]),
      ) as Record<string, number>;
      const cells = element.querySelectorAll("tbody tr:first-child td");
      const titleStyle = getComputedStyle(cells[0]!.firstElementChild!);
      const artistStyle = getComputedStyle(cells[1]!.firstElementChild!);
      const keyStyle = getComputedStyle(cells[2]!.firstElementChild!);
      const libraryStyle = getComputedStyle(cells[3]!.firstElementChild!);

      return {
        widths,
        fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
        titleOverflowWrap: titleStyle.overflowWrap,
        titleWordBreak: titleStyle.wordBreak,
        titleLineClamp: titleStyle.getPropertyValue("-webkit-line-clamp"),
        keyWhiteSpace: keyStyle.whiteSpace,
        artistWhiteSpace: artistStyle.whiteSpace,
        artistTextOverflow: artistStyle.textOverflow,
        libraryWhiteSpace: libraryStyle.whiteSpace,
        libraryTextOverflow: libraryStyle.textOverflow,
      };
    });
  const expectColumnLayout = (
    layout: Awaited<ReturnType<typeof measureColumns>>,
  ) => {
    expect(layout.widths.Title).toBeGreaterThan(layout.widths.Artist! * 2);
    expect(
      Math.abs(layout.widths.Artist! - layout.widths.Library!),
    ).toBeLessThan(2);
    expect(layout.widths.Key! / layout.fontSize).toBeGreaterThanOrEqual(3.2);
    expect(layout.widths.Key! / layout.fontSize).toBeLessThanOrEqual(3.8);
    expect(layout.titleOverflowWrap).toBe("normal");
    expect(layout.titleWordBreak).toBe("normal");
    expect(layout.titleLineClamp).toBe("2");
    expect(layout.keyWhiteSpace).toBe("nowrap");
    expect(layout.artistWhiteSpace).toBe("nowrap");
    expect(layout.artistTextOverflow).toBe("ellipsis");
    expect(layout.libraryWhiteSpace).toBe("nowrap");
    expect(layout.libraryTextOverflow).toBe("ellipsis");
  };
  await page.setViewportSize({ width: 320, height: 640 });
  expectColumnLayout(await measureColumns());
  await page.setViewportSize({ width: 1280, height: 800 });
  expectColumnLayout(await measureColumns());

  await page.getByRole("button", { name: "Next page" }).click();
  expect(await bodyRows.count()).toBeGreaterThan(0);
  await expect(bodyRows.first()).toContainText("Synthetic Song");

  await page.getByRole("textbox", { name: "Search" }).fill("Synthetic Song");
  await page.getByRole("button", { name: "Artist", exact: true }).click();
  await expect(bodyRows.first()).toContainText("Artist 00");
  await page.getByRole("button", { name: "Artist", exact: true }).click();
  await expect(bodyRows.first()).toContainText("Artist 50");

  await page.locator('summary[aria-label="Columns"]').click();
  await page.getByRole("checkbox", { name: "Library", exact: true }).uncheck();
  await page.reload();
  await expect(
    table.getByRole("columnheader", { name: "Library" }),
  ).toHaveCount(0);
  await expect(table.locator("colgroup col")).toHaveCount(
    await table.locator("thead th").count(),
  );
  await page
    .getByRole("textbox", { name: "Search" })
    .fill("Artist 07 synthetic-43");
  await expect(bodyRows).toHaveCount(1);
  await page.getByRole("textbox", { name: "Search" }).fill("");
  await page.getByRole("button", { name: "Setlists", exact: true }).click();
  await expect(table.getByRole("link", { name: "E2E setlist" })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Artist" })).toHaveCount(
    0,
  );

  await page.setViewportSize({ width: 320, height: 640 });
  const toolbar = page.locator("[data-song-table-toolbar]");
  const toolbarHeight = await toolbar.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(toolbarHeight).toBeLessThanOrEqual(80);
  const toolbarLayout = await toolbar.evaluate((element) => {
    const toolbarRect = element.getBoundingClientRect();
    const childRects = Array.from(element.children).map((child) => {
      const { left, right, top, bottom } = child.getBoundingClientRect();
      return { left, right, top, bottom };
    });
    return {
      searchWidth: element.querySelector("input")?.getBoundingClientRect()
        .width,
      fits:
        childRects.every(
          ({ left, right }) =>
            left >= toolbarRect.left - 0.5 && right <= toolbarRect.right + 0.5,
        ) &&
        childRects.every((rect, index) =>
          childRects
            .slice(index + 1)
            .every(
              (other) =>
                rect.right <= other.left + 0.5 ||
                rect.left >= other.right - 0.5 ||
                rect.bottom <= other.top + 0.5 ||
                rect.top >= other.bottom - 0.5,
            ),
        ),
    };
  });
  expect(toolbarLayout.searchWidth).toBeGreaterThanOrEqual(200);
  expect(toolbarLayout.fits).toBe(true);
  await expect(page.locator('[aria-label="New session"]')).toBeInViewport();
  await expect(
    page.getByRole("link", { name: "New song", exact: true }),
  ).toBeInViewport();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Libraries", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Libraries" });
  const syncButton = panel.getByRole("button", { name: "Sync library" });
  await expect(syncButton).toBeVisible();
  await syncButton.click();
  await expect(syncButton).toBeEnabled();
});
