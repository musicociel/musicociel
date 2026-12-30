import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  appUrl,
  createGuestPass,
  desktopViewport,
  joinSession,
  startSession,
  waitForCurrentSong,
  gotoApp,
  expectAppUrl,
  openSessionActivity,
} from "./helpers.js";

test("keeps a chord-split word on one line at 320px", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/chord-word-wrap.cho"),
  );
  const word = page.locator('.song-word[data-lyrics="avant"]');
  await expect(word).toBeVisible();
  const lyricParts = word.locator(".lyric-segment");
  await expect(lyricParts).toHaveCount(2);
  const tops = await lyricParts.evaluateAll((parts) =>
    parts.map((part) => part.getBoundingClientRect().top),
  );
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  const avantBoxes = await lyricParts.evaluateAll((parts) =>
    parts.map((part) => part.getBoundingClientRect()),
  );
  expect(avantBoxes[1]!.left - avantBoxes[0]!.right).toBeLessThanOrEqual(1);

  const multiChordLine = page
    .locator(".song-line")
    .filter({ hasText: "Sol7sus" });
  const chordBoxes = await multiChordLine
    .locator(".chord-symbol:not(.chord-placeholder)")
    .evaluateAll((symbols) =>
      symbols.map((symbol) => {
        const rect = symbol.getBoundingClientRect();
        return {
          text: symbol.textContent?.trim() ?? "",
          left: rect.left,
          right: rect.right,
        };
      }),
    );
  expect(chordBoxes.map((box) => box.text)).toEqual([
    "Sol7sus",
    "Sol7",
    "Fa",
    "Sol",
  ]);
  for (let index = 1; index < chordBoxes.length; index += 1) {
    expect(
      chordBoxes[index]!.left - chordBoxes[index - 1]!.right,
    ).toBeGreaterThanOrEqual(4);
  }

  const overhangLine = page
    .locator(".song-line")
    .filter({ hasText: "Laadd2/Mi" })
    .first();
  const jeBox = await overhangLine
    .locator('.song-word[data-lyrics="je"]')
    .evaluate((el) => el.getBoundingClientRect());
  const menvoleraiBox = await overhangLine
    .locator('.song-word[data-lyrics="m’envolerai."]')
    .evaluate((el) => el.getBoundingClientRect());
  expect(menvoleraiBox.left - jeBox.right).toBeGreaterThan(0);
  expect(menvoleraiBox.left - jeBox.right).toBeLessThan(16);
  const overhangChords = await overhangLine
    .locator(".chord-symbol:not(.chord-placeholder)")
    .evaluateAll((symbols) =>
      symbols.map((symbol) => symbol.getBoundingClientRect()),
    );
  expect(overhangChords).toHaveLength(2);
  expect(
    overhangChords[1]!.left - overhangChords[0]!.right,
  ).toBeGreaterThanOrEqual(4);

  const chordBeforeSpaceSurrounded = page
    .locator(".song-line")
    .filter({ hasText: "vais" });
  const surroundedJeBox = await chordBeforeSpaceSurrounded
    .locator('.song-word[data-lyrics="je"]')
    .evaluate((el) => el.getBoundingClientRect());
  const vaisBox = await chordBeforeSpaceSurrounded
    .locator('.song-word[data-lyrics="vais"]')
    .evaluate((el) => el.getBoundingClientRect());
  expect(vaisBox.left - surroundedJeBox.right).toBeGreaterThan(0);
  expect(vaisBox.left - surroundedJeBox.right).toBeLessThan(16);

  const chordBeforeSpaceTight = page
    .locator(".song-line")
    .filter({ hasText: "puis" });
  const etBox = await chordBeforeSpaceTight
    .locator('.song-word[data-lyrics="et"]')
    .evaluate((el) => el.getBoundingClientRect());
  const puisBox = await chordBeforeSpaceTight
    .locator('.song-word[data-lyrics="puis"]')
    .evaluate((el) => el.getBoundingClientRect());
  expect(puisBox.left - etBox.right).toBeGreaterThan(0);
  expect(puisBox.left - etBox.right).toBeLessThan(16);

  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  const mixedLine = page
    .locator(".song-line")
    .filter({ hasText: /That.*saved/u });
  const chordlessWord = mixedLine.locator(".song-word").filter({
    hasText: "That",
  });
  const chordedWord = mixedLine.locator(".song-word").filter({
    hasText: "saved",
  });
  await expect(chordlessWord).toBeVisible();
  await expect(chordedWord).toBeVisible();
  const chordlessLyricTop = await chordlessWord
    .locator(".lyric-segment")
    .first()
    .evaluate((part) => part.getBoundingClientRect().top);
  const chordedLyricTop = await chordedWord
    .locator(".lyric-segment")
    .first()
    .evaluate((part) => part.getBoundingClientRect().top);
  expect(Math.abs(chordlessLyricTop - chordedLyricTop)).toBeLessThanOrEqual(1);

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/paged-reader.cho"),
  );
  const chordlessLine = page
    .locator(".song-line")
    .filter({ hasText: "Lanterns trace the winding road" })
    .first();
  await expect(chordlessLine).toBeVisible();
  await expect(chordlessLine.locator(".chord-symbol")).toHaveCount(0);
});

test("searching a new song does not carry the previous key", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await expect(
    page.getByRole("heading", { name: "Amazing Grace", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  const key = page.getByRole("combobox", { name: "Key", exact: true });
  await page.getByRole("button", { name: "Key +1", exact: true }).click();
  await expect(key).toHaveValue("1");
  await page
    .getByRole("button", { name: "Hide display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Search", exact: true }).click();

  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("searchbox", { name: /Search songs/u }).fill("vision");
  const result = search.locator("li").filter({ hasText: "Be Thou My Vision" });
  await expect(result).toBeVisible();
  await result.getByRole("link").click();

  await expectAppUrl(page, /\/be-thou-my-vision\.cho$/u);
  await expect(
    page.getByRole("heading", { name: "Be Thou My Vision", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect(key).toHaveValue("0");
  await expect(key.locator("option:checked")).toHaveText("D (original)");
  await expect(page.getByRole("dialog", { name: "Search" })).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Amazing Grace", exact: true }),
  ).toHaveCount(0);
});

test("grid chords transpose and disappear in lyrics-only mode", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/grid-chords.cho"));
  const gridRows = page.locator(".song-grid");
  await expect(gridRows).toHaveCount(2);
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Key +1", exact: true }).click();
  await page.getByRole("button", { name: "Key +1", exact: true }).click();
  await expect(gridRows.nth(0)).toContainText("D");
  await expect(gridRows.nth(0)).toContainText("A");
  await expect(gridRows.nth(1)).toContainText("D7(b9, #11)");
  await expect(gridRows.nth(1)).toContainText("G");
  expect(
    await gridRows.first().evaluate((row) => getComputedStyle(row).whiteSpace),
  ).toBe("pre");

  const displayMode = page.getByRole("group", { name: "Display mode" });
  await displayMode
    .getByRole("button", { name: "Lyrics", exact: true })
    .click();
  await expect(gridRows).toHaveCount(0);
  await displayMode.getByRole("button", { name: /chords/iu }).click();
  await expect(gridRows).toHaveCount(2);
});

test("chord names can be reformatted and persist across reloads", async ({
  page,
  server,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("musicociel.theme", "light"),
  );
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/chord-style.cho"));
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  const chordNames = page.getByLabel("Chord names");
  const chord = (name: string) =>
    page.locator(".chord-symbol").filter({ hasText: new RegExp(`^${name}$`) });

  await expect(chordNames).toHaveValue("source");
  await expect(chordNames.locator("option")).toHaveText([
    "As written",
    "English (C D E … B)",
    "German (C D E … H)",
    "Latin (Do Ré Mi …)",
  ]);
  await expect(chord("B")).toHaveCount(1);
  await expect(chord("Bb")).toHaveCount(1);

  await chordNames.selectOption("german");
  await expect(chord("H")).toHaveCount(1);
  await expect(chord("B")).toHaveCount(1);

  await page.reload();
  await expect(page.getByLabel("Chord names")).toHaveValue("german");
  await expect(chord("H")).toHaveCount(1);
  await expect(chord("B")).toHaveCount(1);

  await page.getByLabel("Chord names").selectOption("latin");
  await expect(chord("Si")).toHaveCount(1);
  await expect(chord("Sib")).toHaveCount(1);

  await page.getByLabel("Chord names").selectOption("source");
  await expect(chord("B")).toHaveCount(1);
  await expect(chord("Bb")).toHaveCount(1);

  const screenshotDir = process.env.MUSICOCIEL_CHORD_STYLE_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.getByLabel("Chord names").selectOption("german");
    await expect(chord("H")).toHaveCount(1);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: `${screenshotDir}/chord-style-390x844.png`,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({
      path: `${screenshotDir}/chord-style-1280x800.png`,
    });
  }
});

test("key and capo controls change chords, wrap, and reset to song defaults", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  const key = page.getByRole("combobox", { name: "Key", exact: true });
  const chord = (name: string) =>
    page.locator(".chord-symbol").filter({ hasText: new RegExp(`^${name}$`) });
  await expect(chord("G").first()).toBeVisible();

  await key.selectOption({ label: "A (+2)" });
  await expect(chord("A").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reset to song key" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reset to song key" }).click();
  await expect(chord("G").first()).toBeVisible();

  await key.selectOption("-5");
  await page.getByRole("button", { name: "Key −1" }).click();
  await expect(key).toHaveValue("6");
  await page.getByRole("button", { name: "Key +1" }).click();
  await expect(key).toHaveValue("-5");
  await page.getByRole("button", { name: "Reset to song key" }).click();

  await page.getByRole("button", { name: "Capo +1" }).click();
  await expect(page.locator('[data-control-value="capo"]')).toHaveText("1");
  await expect(chord("F#").first()).toBeVisible();
  await expect(page.locator("header.song-topbar")).toContainText("Key: F#");
  await expect(page.locator("header.song-topbar")).toContainText("Capo: 1");
  await page.getByRole("button", { name: "Reset to song capo" }).click();
  await expect(page.locator('[data-control-value="capo"]')).toHaveText("0");
  await expect(chord("G").first()).toBeVisible();
  await expect(page.locator("header.song-topbar")).not.toContainText("Capo:");
});

test("negative setlist capos round-trip and song font size reaches 10px", async ({
  page,
  server,
}) => {
  const setlistUrl = appUrl(
    server.localUrl,
    "/lib/e2e/setlist/e2e.setlist.musicociel",
  );
  await gotoApp(page, setlistUrl);
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  const firstRow = page
    .locator("[data-setlist-entry]")
    .filter({ hasText: "Amazing Grace" })
    .first();
  await firstRow.getByRole("button", { name: "Key, capo & comment" }).click();
  const optionsDialog = page.getByRole("dialog", {
    name: /Key, capo & comment/u,
  });
  await expect(optionsDialog).toBeVisible();
  const decreaseCapo = optionsDialog.getByRole("button", { name: "Capo −1" });
  for (let step = 0; step < 3; step += 1) await decreaseCapo.click();
  await expect(optionsDialog.locator('[data-control-value="capo"]')).toHaveText(
    "-3",
  );
  await optionsDialog
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(optionsDialog).toHaveCount(0);
  const savedSetlist = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/libraries/e2e/files/e2e.setlist.musicociel" &&
      response.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await savedSetlist;
  await page.reload();
  await expect(
    page
      .locator("[data-setlist-entry]")
      .filter({ hasText: "Amazing Grace" })
      .first(),
  ).toContainText("Capo -3");

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  const fontSizeDecrease = page.getByRole("button", {
    name: "Font size −2",
  });
  for (let step = 0; step < 7; step += 1) await fontSizeDecrease.click();
  await expect(fontSizeDecrease).toBeDisabled();
  await expect(page.locator(".reader").first()).toHaveCSS("font-size", "10px");
});

test("making a planned song current from its page updates a follower", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  try {
    await startSession(page, server, "Song page current");
    await openSessionActivity(page);
    const followLink = await createGuestPass(page, {
      label: "E2E song page follower",
      roles: ["follower"],
    });
    const followerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(followerContext);
    const follower = await joinSession(
      followerContext,
      server,
      followLink.secret,
      "Song page follower",
      { baseUrl: `http://musicociel-test.localhost:${server.port}` },
    );
    await waitForCurrentSong(follower, "Amazing Grace");

    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/be-thou-my-vision.cho"),
    );
    await expect(
      page.getByRole("heading", { name: "Be Thou My Vision", exact: true }),
    ).toBeVisible();
    const makeCurrent = page.getByRole("button", {
      name: "Make current",
      exact: true,
    });
    await expect(makeCurrent).toBeVisible();
    await makeCurrent.click();
    await waitForCurrentSong(follower, "Be Thou My Vision");
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
