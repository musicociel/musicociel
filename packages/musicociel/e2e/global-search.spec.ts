import { expect, test } from "./fixtures.js";
import {
  appUrl,
  openSessionPanel,
  startSession,
  waitForConnection,
  waitForCurrentSong,
  gotoApp,
  expectAppUrl,
  waitForAppUrl,
} from "./helpers.js";

test("home shows proactive preparation progress and search results expose song metadata", async ({
  page,
  server,
}) => {
  let releaseDownloads = () => {};
  const downloadsGate = new Promise<void>((resolve) => {
    releaseDownloads = resolve;
  });
  await page.route("**/api/libraries/e2e/at/**", async (route) => {
    await downloadsGate;
    await route.continue();
  });
  try {
    await gotoApp(page, server.localUrl);
    await expect(page.getByText(/Preparing search/u)).toBeVisible();
    await expect(
      page.getByRole("progressbar", { name: "Preparing search" }),
    ).toBeVisible();
    releaseDownloads();
    await expect(page.getByText(/Preparing search/u)).toHaveCount(0);

    await page.getByRole("button", { name: "Search", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search" });
    const input = search.getByRole("searchbox", { name: /Search songs/u });
    await input.fill("Chord Style");
    const chordRow = search.locator("li").filter({ hasText: "Chord Style" });
    await expect(chordRow).toBeVisible({ timeout: 1000 });
    await expect(chordRow.getByText(/Key\s+Bb/u)).toBeVisible();
    await expect(chordRow.getByTitle("Has lyrics")).toBeVisible();
    await expect(chordRow.getByTitle("Has guitar chords")).toBeVisible();
    await expect(chordRow.getByTitle("Has a score")).toHaveCount(0);

    await input.fill("Instrumental Chords");
    const scoreRow = search
      .locator("li")
      .filter({ hasText: "Instrumental Chords" });
    await expect(scoreRow).toBeVisible();
    await expect(scoreRow.getByText(/Key\s+C/u)).toBeVisible();
    await expect(scoreRow.getByText("E2E Ensemble")).toBeVisible();
    await expect(scoreRow.getByTitle("Has a score")).toBeVisible();
    const chordsIcon = scoreRow.getByTitle("Has guitar chords");
    await expect(chordsIcon).toBeVisible();
    await expect(scoreRow.getByTitle("Has lyrics")).toHaveCount(0);
    const searchTitleBox = await scoreRow
      .getByText("Instrumental Chords", { exact: true })
      .boundingBox();
    const searchIconBox = await chordsIcon.boundingBox();
    const searchIconGap =
      searchIconBox!.x - (searchTitleBox!.x + searchTitleBox!.width);
    expect(searchIconGap).toBeGreaterThanOrEqual(0);
    expect(searchIconGap).toBeLessThan(24);
    expect(searchIconBox!.width).toBeGreaterThanOrEqual(14);

    await input.fill("Multi Voice Score");
    const multiVoiceRow = search
      .locator("li")
      .filter({ hasText: "Multi Voice Score" });
    await expect(multiVoiceRow).toBeVisible();
    await expect(multiVoiceRow.getByTitle("Score voices: 2")).toBeVisible();
  } finally {
    releaseDownloads();
    await page.unroute("**/api/libraries/e2e/at/**");
  }
});

test("global search popup filters songs and persists filters across reload", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  const chordRow = search.locator("li").filter({ hasText: "Chord Style" });
  const multiVoiceRow = search
    .locator("li")
    .filter({ hasText: "Multi Voice Score" });
  const nwctxtRow = search.locator("li").filter({ hasText: "NWCTXT Score" });
  const instrumentalRow = search
    .locator("li")
    .filter({ hasText: "Instrumental Chords" });
  await expect(chordRow).toBeVisible();
  await expect(instrumentalRow).toBeVisible();

  const filterTrigger = search.getByRole("button", {
    name: "Search filters",
    exact: true,
  });
  await expect(filterTrigger).toHaveText("");
  await filterTrigger.click();
  const filtersPopup = search.getByRole("dialog", { name: "Search filters" });
  await expect(filtersPopup).toBeVisible();
  const libraryPicker = filtersPopup.getByRole("combobox", {
    name: "Add a library filter",
  });
  const libraryBox = await libraryPicker.boundingBox();
  const kindBox = await filtersPopup
    .getByRole("button", { name: "Songs" })
    .boundingBox();
  expect(libraryBox!.y).toBeLessThan(kindBox!.y);
  await filtersPopup.getByRole("switch", { name: "Score" }).click();
  await filtersPopup.getByRole("button", { name: "2", exact: true }).click();
  await expect(filterTrigger.getByText("2", { exact: true })).toBeVisible();
  await expect(chordRow).toHaveCount(0);
  await expect(instrumentalRow).toHaveCount(0);
  await expect(multiVoiceRow).toBeVisible();
  await expect(multiVoiceRow.getByTitle("Score voices: 2")).toBeVisible();
  await expect(nwctxtRow).toBeVisible();
  await expect(nwctxtRow.getByTitle("Score voices: 2")).toBeVisible();

  await libraryPicker.fill("e2e");
  await filtersPopup.getByRole("option", { name: "e2e" }).click();
  await expect(
    filtersPopup.getByRole("button", { name: "Remove filter e2e" }),
  ).toBeVisible();
  await expect(filterTrigger.getByText("3", { exact: true })).toBeVisible();
  await libraryPicker.fill("e2e");
  await expect(filtersPopup.getByText("No matching libraries")).toBeVisible();

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(async () => {
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible({
      timeout: 250,
    });
  }).toPass();
  const reopened = page.getByRole("dialog", { name: "Search" });
  await expect(
    reopened.locator("li").filter({ hasText: "Chord Style" }),
  ).toHaveCount(0);
  await expect(
    reopened.locator("li").filter({ hasText: "Multi Voice Score" }),
  ).toBeVisible();

  await reopened.getByRole("button", { name: "Search filters" }).click();
  const reopenedPopup = reopened.getByRole("dialog", {
    name: "Search filters",
  });
  await expect(
    reopenedPopup.getByRole("switch", { name: "Score" }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(
    reopenedPopup.getByRole("button", { name: "2", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    reopenedPopup.getByRole("button", { name: "Remove filter e2e" }),
  ).toBeVisible();

  await reopenedPopup.getByRole("button", { name: "Setlists" }).click();
  await expect(
    reopened.getByRole("searchbox", { name: "Search setlists" }),
  ).toBeVisible();
  await expect(
    reopenedPopup.getByRole("switch", { name: "Score" }),
  ).toHaveCount(0);
  await expect(
    reopenedPopup.getByRole("button", { name: "2", exact: true }),
  ).toHaveCount(0);
  const reopenedFilterTrigger = reopened.getByRole("button", {
    name: "Search filters",
  });
  await expect(
    reopenedFilterTrigger.getByText("1", { exact: true }),
  ).toBeVisible();
  await expect(
    reopenedFilterTrigger.getByText("3", { exact: true }),
  ).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(async () => {
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible({
      timeout: 250,
    });
  }).toPass();
  await expect(
    page
      .getByRole("dialog", { name: "Search" })
      .getByRole("searchbox", { name: "Search setlists" }),
  ).toBeVisible();
});

test("library browsing stays responsive while publication files download", async ({
  page,
  server,
}) => {
  let startedDownloads = 0;
  let releaseDownloads = () => {};
  const downloadsGate = new Promise<void>((resolve) => {
    releaseDownloads = resolve;
  });
  await page.route("**/api/libraries/e2e/at/**", async (route) => {
    startedDownloads += 1;
    await downloadsGate;
    await route.continue();
  });
  try {
    await gotoApp(page, server.localUrl);
    await expect
      .poll(() => startedDownloads, { timeout: 5000 })
      .toBeGreaterThanOrEqual(4);
    await page.getByRole("link", { name: "e2e", exact: true }).click();
    await expect(
      page.getByText("chord-style.cho", { exact: true }),
    ).toBeVisible({
      timeout: 2000,
    });
  } finally {
    releaseDownloads();
  }
});

test("global search refreshes its cached song index when reopened", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  const searchTrigger = page.getByRole("button", {
    name: "Search",
    exact: true,
  });
  await searchTrigger.click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Amazing Grace");
  await expect(
    search.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);

  const editor = await page.context().newPage();
  await gotoApp(
    editor,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await editor.getByRole("button", { name: "More", exact: true }).click();
  await editor.getByRole("button", { name: "Delete", exact: true }).click();
  const confirmation = editor.getByRole("dialog", { name: "Delete song" });
  await confirmation
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await waitForAppUrl(editor, (url) => url.pathname === "/");
  await editor.close();

  await searchTrigger.click();
  const refreshedSearch = page.getByRole("dialog", { name: "Search" });
  const input = refreshedSearch.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await input.fill("Amazing Grace");
  await expect(
    refreshedSearch.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toHaveCount(0);
});

test("global search keeps result positions stable while refreshing", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  const searchTrigger = page.getByRole("button", {
    name: "Search",
    exact: true,
  });
  await searchTrigger.click();
  let search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Amazing Grace");
  const result = search.locator("li").filter({ hasText: "Amazing Grace" });
  await expect(result).toBeVisible();
  const before = await result.boundingBox();
  expect(before).not.toBeNull();
  await page.keyboard.press("Escape");

  let releaseLoad = () => {};
  let markLoadStarted = () => {};
  const loadGate = new Promise<void>((resolve) => (releaseLoad = resolve));
  const loadStarted = new Promise<void>(
    (resolve) => (markLoadStarted = resolve),
  );
  await page.route("**/api/libraries", async (route) => {
    markLoadStarted();
    await loadGate;
    await route.continue();
  });

  try {
    await searchTrigger.click();
    search = page.getByRole("dialog", { name: "Search" });
    await loadStarted;
    const refreshedResult = search
      .locator("li")
      .filter({ hasText: "Amazing Grace" });
    await expect(refreshedResult).toBeVisible();
    await expect(search.getByRole("status")).toBeVisible();
    const during = await refreshedResult.boundingBox();
    expect(during).not.toBeNull();
    expect(during!.x).toBeCloseTo(before!.x, 1);
    expect(during!.y).toBeCloseTo(before!.y, 1);
    expect(during!.width).toBeCloseTo(before!.width, 1);
    expect(during!.height).toBeCloseTo(before!.height, 1);

    releaseLoad();
    await expect(search.getByRole("status")).toHaveCount(0);
    const after = await refreshedResult.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.x).toBeCloseTo(before!.x, 1);
    expect(after!.y).toBeCloseTo(before!.y, 1);
    expect(after!.width).toBeCloseTo(before!.width, 1);
    expect(after!.height).toBeCloseTo(before!.height, 1);
  } finally {
    releaseLoad();
    await page.unroute("**/api/libraries");
  }
});

test("global search shows previous results without waiting for the server", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Amazing Grace");
  const result = search.locator("li").filter({ hasText: "Amazing Grace" });
  await expect(result).toBeVisible();
  await result.locator("a").click();
  await expectAppUrl(page, /\/lib\/e2e\/song\/amazing-grace\.cho$/u);

  let releaseLibraries = () => {};
  const librariesGate = new Promise<void>(
    (resolve) => (releaseLibraries = resolve),
  );
  await page.route("**/api/libraries", async (route) => {
    await librariesGate;
    await route.continue().catch(() => {});
  });
  try {
    await page.keyboard.press("Control+k");
    const reopened = page.getByRole("dialog", { name: "Search" });
    await expect(
      reopened.locator("li").filter({ hasText: "Amazing Grace" }),
    ).toBeVisible({ timeout: 1000 });
    await page.keyboard.press("Escape");

    await page.reload({ waitUntil: "domcontentloaded" });
    const reloaded = page.getByRole("dialog", { name: "Search" });
    // The shortcut handler is attached on hydration, after domcontentloaded.
    await expect(async () => {
      await page.keyboard.press("Control+k");
      await expect(reloaded).toBeVisible({ timeout: 250 });
    }).toPass();
    await expect(
      reloaded.locator("li").filter({ hasText: "Amazing Grace" }),
    ).toBeVisible();
  } finally {
    releaseLibraries();
    await page.unroute("**/api/libraries");
  }
});

test("global search preserves its query across navigation and reload until cleared", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  const input = search.getByRole("searchbox", { name: /Search songs/u });
  await input.fill("Amazing Grace");
  await expect
    .poll(() =>
      page.evaluate(() =>
        sessionStorage.getItem("musicociel.globalSearch.query"),
      ),
    )
    .toBe("Amazing Grace");
  const result = search.locator("li").filter({ hasText: "Amazing Grace" });
  await expect(result).toBeVisible();
  await result.locator("a").click();
  await expectAppUrl(page, /\/lib\/e2e\/song\/amazing-grace\.cho$/u);
  await expect(
    page.getByRole("heading", { name: "Amazing Grace" }),
  ).toBeVisible();

  await page.keyboard.press("Control+k");
  const reopened = page.getByRole("dialog", { name: "Search" });
  const reopenedInput = reopened.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await expect(reopenedInput).toHaveValue("Amazing Grace");
  await expect(
    reopened.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();

  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const reloadedSearch = page.getByRole("dialog", { name: "Search" });
  const reloadedInput = reloadedSearch.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await expect(reloadedInput).toHaveValue("Amazing Grace");
  await expect(
    reloadedSearch.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();

  await reloadedInput.fill("");
  await expect
    .poll(() =>
      page.evaluate(() =>
        sessionStorage.getItem("musicociel.globalSearch.query"),
      ),
    )
    .toBeNull();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("dialog", { name: "Search" }).getByRole("searchbox", {
      name: /Search songs/u,
    }),
  ).toHaveValue("");
});

test("search actions recover after the server returns online", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Search online recovery");
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const warmSearch = page.getByRole("dialog", { name: "Search" });
  await warmSearch
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Chord Style");
  await expect(
    warmSearch.locator("li").filter({ hasText: "Chord Style" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.route("**/api/libraries", (route) => route.abort());
  await page.reload();
  await page.getByRole("button", { name: "Search", exact: true }).click();

  const search = page.getByRole("dialog", { name: "Search" });
  const input = search.getByRole("searchbox", { name: /Search songs/u });
  await input.fill("Chord Style");
  const addAndMakeCurrent = search
    .locator("li")
    .filter({ hasText: "Chord Style" })
    .getByRole("button", { name: "Add and make current" });
  await expect(addAndMakeCurrent).toBeVisible();
  await expect(addAndMakeCurrent).toBeDisabled();
  await page.keyboard.press("Escape");

  await page.unroute("**/api/libraries");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const reopenedSearch = page.getByRole("dialog", { name: "Search" });
  const reopenedInput = reopenedSearch.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await reopenedInput.fill("Chord Style");
  await expect(
    reopenedSearch
      .locator("li")
      .filter({ hasText: "Chord Style" })
      .getByRole("button", { name: "Add and make current" }),
  ).toBeEnabled();
});

test("adds a home search result to the current live session", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Home search add");
  await gotoApp(page, server.localUrl);
  const returnButton = page.getByRole("link", {
    name: /^Back to session:/u,
  });
  await expect(returnButton).toBeVisible();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Chord Style");
  const result = search.locator("li").filter({ hasText: "Chord Style" });
  await expect(result).toBeVisible();
  await expect(
    result.getByRole("button", { name: "Add and make current" }),
  ).toBeVisible();
  await expect(
    result.getByRole("button", { name: "Make current", exact: true }),
  ).toHaveCount(0);
  await result.getByRole("button", { name: "Add to plan" }).click();
  await expect(search).toHaveCount(0);
  await expectAppUrl(page, /\/session\/[^/]+$/u);
  await waitForCurrentSong(page, /Chord Style/u);
  const sessionSong = page.locator(".session-song");
  await expect
    .poll(
      async () =>
        (await sessionSong.getAttribute("data-viewed-entry")) !==
        (await sessionSong.getAttribute("data-live-entry")),
    )
    .toBe(true);

  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const plannedSearch = page.getByRole("dialog", { name: "Search" });
  const plannedResult = plannedSearch
    .locator("li")
    .filter({ hasText: "Chord Style" });
  await expect(
    plannedResult.getByRole("button", { name: "Add to plan" }),
  ).toBeVisible();
  await expect(
    plannedResult.getByRole("button", { name: "Make current", exact: true }),
  ).toBeVisible();
  await expect(
    plannedResult.getByRole("button", { name: "Add and make current" }),
  ).toHaveCount(0);
  await plannedResult
    .getByRole("button", { name: "Make current", exact: true })
    .click();
  await expectAppUrl(page, /\/session\/[^/]+$/u);
  await waitForCurrentSong(page, /Chord Style/u);
  await expect
    .poll(
      async () =>
        (await sessionSong.getAttribute("data-viewed-entry")) ===
        (await sessionSong.getAttribute("data-live-entry")),
    )
    .toBe(true);
  await openSessionPanel(page);
  await expect(
    page.locator(".plan-row").filter({ hasText: /Chord Style|chord-style/u }),
  ).toBeVisible();
});

test("refreshes song-page session actions after a plan change in another tab", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Cross-tab plan refresh");
  const songPage = await page.context().newPage();
  try {
    await gotoApp(
      songPage,
      appUrl(server.localUrl, "/lib/e2e/song/chord-style.cho"),
    );
    await expect(
      songPage.getByRole("button", { name: "Add and make current" }),
    ).toBeVisible();

    await gotoApp(page, server.localUrl);
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search" });
    await search
      .getByRole("searchbox", { name: /Search songs/u })
      .fill("Chord Style");
    const result = search.locator("li").filter({ hasText: "Chord Style" });
    await expect(result).toBeVisible();
    await result.getByRole("button", { name: "Add to plan" }).click();

    await expect(
      songPage.getByRole("button", { name: "Make current", exact: true }),
    ).toBeVisible();
    await expect(
      songPage.getByRole("button", { name: "Add and make current" }),
    ).toHaveCount(0);
  } finally {
    await songPage.close();
  }
});

test("making a planned song current from its page updates a follower", async ({
  page,
  server,
}) => {
  const room = await startSession(page, server, "Song page make current");
  const follower = await page.context().newPage();
  try {
    await gotoApp(follower, appUrl(server.localUrl, `/session/${room}`));
    await waitForConnection(follower, true);
    await waitForCurrentSong(follower, "Amazing Grace");
    const followerSong = follower.locator(".session-song");
    const liveEntryBefore = await followerSong.getAttribute("data-live-entry");
    expect(liveEntryBefore).toBeTruthy();
    await expect(
      follower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/be-thou-my-vision.cho"),
    );
    const makeCurrent = page.getByRole("button", {
      name: "Make current",
      exact: true,
    });
    await expect(makeCurrent).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: "Add to plan", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Add and make current" }),
    ).toHaveCount(0);
    await makeCurrent.click();
    await expectAppUrl(page, new RegExp(`/session/${room}$`, "u"));
    await waitForCurrentSong(page, "Be Thou My Vision");
    await expect
      .poll(() => followerSong.getAttribute("data-live-entry"))
      .not.toBe(liveEntryBefore);
    const liveEntryAfter = await followerSong.getAttribute("data-live-entry");
    await expect
      .poll(() => followerSong.getAttribute("data-viewed-entry"))
      .toBe(liveEntryAfter);
    await waitForCurrentSong(follower, "Be Thou My Vision");
  } finally {
    await follower.close();
  }
});

test("modified search-result clicks do not stop session following", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Modified search click");
  await expect(
    page.getByRole("button", { name: "Following", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Chord Style");
  const result = search.locator("li").filter({ hasText: "Chord Style" });
  await expect(result).toBeVisible();

  const newTabPromise = page.context().waitForEvent("page");
  const click = result.locator("a").click({ modifiers: ["Control"] });
  const newTab = await newTabPromise;
  await click;
  await expectAppUrl(newTab, /\/lib\/e2e\/song\/chord-style\.cho$/u);
  await newTab.close();
  await expect(
    page.getByRole("button", { name: "Following", exact: true }),
  ).toBeVisible();
});
