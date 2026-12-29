import { appUrl, desktopViewport, gotoApp } from "./helpers.js";
import { expect, test } from "./fixtures.js";

test("renders an ABC file as a paginated continuous score with display-mode fallback", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/score-song.abc"));

  const score = page.locator('[data-abc-score][data-abc-rendered="true"]');
  await expect(score).toBeVisible();
  await expect(page.locator("[data-abc-block]")).toHaveCount(0);
  const systemCount = await page.locator(".abc-score-system").count();
  expect(systemCount).toBeGreaterThan(1);

  const pageCount = Number(
    (await page.locator(".paged-view").getAttribute("data-page-count")) ?? "0",
  );
  expect(pageCount).toBeGreaterThan(1);
  await expect(score.locator("[data-index]")).toHaveCount(0);
  await score.locator(".abcjs-notehead").first().dispatchEvent("mousedown");
  await score.locator(".abcjs-notehead").first().dispatchEvent("mouseup");
  await expect(page.locator(".abcjs-note_selected")).toHaveCount(0);

  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/abc-score-mobile.png` });
  }

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Lyrics", exact: true }).click();
  await expect(page.locator("[data-abc-score]")).toHaveCount(0);
  await expect(
    page.locator(".lyric-segment").filter({ hasText: "Singing" }).first(),
  ).toBeVisible();
  expect(await page.locator(".chord-symbol").count()).toBe(0);

  await page
    .getByRole("button", { name: "Lyrics + chords", exact: true })
    .click();
  await expect(page.locator("[data-abc-score]")).toHaveCount(0);
  await expect(
    page.locator(".lyric-segment").filter({ hasText: "Singing" }).first(),
  ).toBeVisible();
  expect(await page.locator(".chord-symbol").count()).toBeGreaterThan(0);
  await expect(page.locator(".chord-symbol").first()).toHaveText("G");
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/abc-chords-mobile.png` });
  }

  await page.getByRole("button", { name: "Score", exact: true }).click();
  await expect(score).toBeVisible();
});

test("shows extracted chords for an instrumental ABC in chords mode", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/instrumental.abc"),
  );
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByRole("button", { name: "Lyrics + chords", exact: true })
    .click();

  await expect(page.locator("[data-abc-score]")).toHaveCount(0);
  expect(
    await page.locator(".chords-only .chord-symbol").count(),
  ).toBeGreaterThan(0);
  await expect(page.locator(".chords-only .chord-symbol").first()).toHaveText(
    "C",
  );
});

test("edits an ABC file with a raw source editor and score preview", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/score-song.abc"));

  await expect(page.getByText("ABC notation", { exact: true })).toBeVisible();
  const sourceEditor = page.locator("textarea");
  await expect(sourceEditor).toHaveValue(/T:Systems In Motion/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
});

test("creates an ABC file from a .abc path in the song editor", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/new"));

  await page.getByLabel("Path").fill("created-score.abc");
  await expect(page.getByText("ABC notation", { exact: true })).toBeVisible();
  await expect(page.locator("textarea")).toHaveValue(/^X:1/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/lib\/e2e\/song\/created-score\.abc$/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
});

test("renders every tune in a multi-tune ABC file", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/multi-tune.abc"));

  const score = page.locator('[data-abc-score][data-abc-rendered="true"]');
  await expect(score).toBeVisible();
  await expect(score).toContainText("First Tune");
  await expect(score).toContainText("Second Tune");
  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/abc-score-desktop.png` });
  }
});
