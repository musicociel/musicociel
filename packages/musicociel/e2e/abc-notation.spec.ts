import { appUrl, desktopViewport, gotoApp } from "./helpers.js";
import { expect, test } from "./fixtures.js";

test("renders ABC notation blocks with transposition, capo, chord styles, and lyrics-only fallback", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/abc-mixed.cho"));

  const blocks = page.locator('[data-abc-block][data-abc-rendered="true"]');
  await expect(blocks).toHaveCount(2);
  await expect(blocks.first().locator("svg")).toBeVisible();

  const introChords = blocks.first().locator("svg .abcjs-chord");
  await expect(introChords).toHaveText(["G", "C", "B", "B♭"]);

  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.evaluate(() =>
      localStorage.setItem("musicociel.theme", "light"),
    );
    await page.reload();
    await expect(blocks).toHaveCount(2);
    await page.setViewportSize(desktopViewport);
    await page.screenshot({ path: `${screenshotDir}/abc-desktop-light.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${screenshotDir}/abc-mobile-light.png` });

    await page.evaluate(() => localStorage.setItem("musicociel.theme", "dark"));
    await page.reload();
    await expect(blocks).toHaveCount(2);
    await page.setViewportSize(desktopViewport);
    await page.screenshot({ path: `${screenshotDir}/abc-desktop-dark.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${screenshotDir}/abc-mobile-dark.png` });

    await page.setViewportSize(desktopViewport);
  }

  // Open display settings
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();

  // Transpose +2 semitones: G->A, C->D, B->C#, Bb->C
  await page.getByRole("button", { name: "Key +1" }).click();
  await page.getByRole("button", { name: "Key +1" }).click();
  await expect(introChords).toHaveText(["A", "D", "C♯", "C"]);

  // Apply capo +2: cancels +2 transposition back to G, C, B, B♭
  await page.getByRole("button", { name: "Capo +1" }).click();
  await page.getByRole("button", { name: "Capo +1" }).click();
  await expect(introChords).toHaveText(["G", "C", "B", "B♭"]);

  // Switch chord names to Latin
  const chordNamesSelect = page.getByLabel("Chord names");
  await chordNamesSelect.selectOption("latin");
  await expect(introChords).toHaveText(["Sol", "Do", "Si", "Si♭"]);

  // Switch chord names to German
  await chordNamesSelect.selectOption("german");
  await expect(introChords).toHaveText(["G", "C", "H", "B"]);

  // Switch to Lyrics-only mode: SVGs hidden, ABC lyrics shown, instrumental ABC collapsed to label
  await page.getByRole("button", { name: "Lyrics", exact: true }).click();
  await expect(page.locator("[data-abc-block]")).toHaveCount(0);
  await expect(
    page.getByText("Sing aloud the morning song", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".song-section h2", { hasText: "Intro" }),
  ).toBeVisible();

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/abc-desktop-lyrics-only.png`,
    });
  }
});

test("sizes embedded ABC blocks to the available paged width", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("musicociel.scoreZoom", "150");
    localStorage.setItem("musicociel.songMode", "chords");
  });
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/abc-mixed.cho"));

  const blocks = page.locator('[data-abc-block][data-abc-rendered="true"]');
  await expect(blocks).toHaveCount(2);
  await expect
    .poll(async () => (await blocks.first().boundingBox())?.width ?? 0)
    .toBeGreaterThan(330);
  const firstBlockWidth = (await blocks.first().boundingBox())?.width ?? 0;
  const firstSvgWidth =
    (await blocks.first().locator("svg").boundingBox())?.width ?? 0;
  expect(firstSvgWidth).toBeGreaterThan(firstBlockWidth - 2);
  const firstBlockHeight = (await blocks.first().boundingBox())?.height ?? 0;
  const firstSvgHeight =
    (await blocks.first().locator("svg").boundingBox())?.height ?? 0;
  expect(firstSvgHeight).toBeLessThan(firstBlockHeight + 2);
  expect(firstSvgHeight).toBeGreaterThan(firstBlockHeight - 2);
  await expect
    .poll(async () =>
      blocks
        .first()
        .evaluate((block) => block.parentElement?.style.transform ?? ""),
    )
    .toContain("scale(1)");
});

test("renders live ABC preview in the song editor", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/abc-mixed.cho"));

  const previewBlocks = page.locator(
    '[data-abc-block][data-abc-rendered="true"]',
  );
  await expect(previewBlocks).toHaveCount(2);
  await expect(previewBlocks.first().locator("svg .abcjs-chord")).toHaveText([
    "G",
    "C",
    "B",
    "B♭",
  ]);
});
