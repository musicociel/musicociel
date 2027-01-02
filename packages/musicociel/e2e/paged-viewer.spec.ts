import type { BrowserContext, Locator } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  appUrl,
  authenticateAsAdmin,
  createGuestPass,
  joinSession,
  openSessionPanel,
  startSession,
  waitForCurrentSong,
  gotoApp,
  openSessionActivity,
  closeSessionActivity,
} from "./helpers.js";

const screenshotDirectory = process.env.MUSICOCIEL_PAGED_VIEWER_SCREENSHOT_DIR;

async function pageInfo(pager: Locator) {
  const label = await pager.getAttribute("aria-label");
  const match = label?.match(/^(\d+) \/ (\d+)$/);
  return match
    ? { current: Number(match[1]), count: Number(match[2]) }
    : { current: 1, count: 1 };
}

async function sessionPageInfo(reader: Locator) {
  return {
    current: Number(await reader.getAttribute("data-current-page")) + 1,
    count: Number(await reader.getAttribute("data-page-count")),
  };
}

async function expectNoPagerOverlap(reader: Locator) {
  await expect
    .poll(() =>
      reader.evaluate((root) => {
        const pager = root.querySelector<HTMLElement>(".paged-view-pager");
        const currentPage = Number(root.getAttribute("data-current-page"));
        if (!pager || !Number.isFinite(currentPage)) return false;
        const pagerRect = pager.getBoundingClientRect();
        const items = Array.from(
          root.querySelectorAll<HTMLElement>("[data-page-item]"),
        ).filter((item) => Number(item.dataset.pageIndex) === currentPage);
        return (
          items.length > 0 &&
          items.every((item) => {
            const rect = item.getBoundingClientRect();
            return !(
              rect.left < pagerRect.right &&
              rect.right > pagerRect.left &&
              rect.top < pagerRect.bottom &&
              rect.bottom > pagerRect.top
            );
          })
        );
      }),
    )
    .toBe(true);
}

async function offPageItemIntersections(reader: Locator) {
  return reader.evaluate((root) => {
    const currentPage = Number(root.dataset.currentPage);
    const bounds = root.getBoundingClientRect();
    return Array.from(root.querySelectorAll<HTMLElement>("[data-page-item]"))
      .filter((item) => Number(item.dataset.pageIndex) !== currentPage)
      .filter((item) => {
        const rect = item.getBoundingClientRect();
        return (
          rect.left < bounds.right &&
          rect.right > bounds.left &&
          rect.top < bounds.bottom &&
          rect.bottom > bounds.top
        );
      })
      .map((item) => ({
        id: item.id,
        page: item.dataset.pageIndex,
        rect: item.getBoundingClientRect().toJSON(),
      }));
  });
}

async function expectNoOffPageItemIntersections(reader: Locator) {
  expect(await offPageItemIntersections(reader)).toEqual([]);
}

async function expectNoOffPageItemsAfterTransition(reader: Locator) {
  await expect.poll(async () => offPageItemIntersections(reader)).toEqual([]);
}

test("mouse text selection across lyrics does not turn pages", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/paged-reader.cho"),
  );
  const reader = page.locator(".paged-view");
  const pager = reader.locator(".paged-view-pager");
  await expect(pager).toBeVisible();
  await expect
    .poll(async () => Number(await reader.getAttribute("data-page-count")))
    .toBeGreaterThan(1);
  const drag = await reader
    .locator('[data-page-item][data-page-index="0"] .song-line')
    .evaluateAll((lines) => {
      for (const line of lines) {
        const segments = Array.from(
          line.querySelectorAll<HTMLElement>(".lyric-segment"),
        ).filter((segment) => segment.textContent?.trim());
        if (segments.length < 2) continue;
        const first = segments[0]!.getBoundingClientRect();
        const last = segments.at(-1)!.getBoundingClientRect();
        if (last.right - first.left <= 40) continue;
        return {
          startX: first.left + 1,
          startY: first.top + first.height / 2,
          endX: last.right - 1,
          endY: last.top + last.height / 2,
        };
      }
      return null;
    });
  if (!drag) throw new Error("No lyric line can be selected with a mouse");
  expect(drag.endX - drag.startX).toBeGreaterThan(40);
  await page.mouse.move(drag.startX, drag.startY);
  await page.mouse.down();
  await page.mouse.move(drag.endX, drag.endY, { steps: 8 });
  await page.mouse.up();

  await expect.poll(async () => (await pageInfo(pager)).current).toBe(1);
  const selectedText = await page.evaluate(
    () => window.getSelection()?.toString().trim() ?? "",
  );
  expect(selectedText.length).toBeGreaterThan(0);
});

test("paginates long songs responsively and preserves chord spacing", async ({
  page,
  server,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/paged-reader.cho"),
  );
  await expect(
    page.getByRole("heading", { name: "Long Paged Reader", exact: true }),
  ).toBeVisible();

  const reader = page.locator(".paged-view");
  const pager = reader.getByRole("group");
  await expect(pager).toBeVisible();
  const desktopPages = (await pageInfo(pager)).count;
  expect(desktopPages).toBeGreaterThan(1);
  await expectNoPagerOverlap(reader);
  await expectNoOffPageItemIntersections(reader);
  const songContent = page.locator("main#song-content");
  await expect
    .poll(() =>
      songContent.evaluate((main) => main.scrollHeight <= main.clientHeight),
    )
    .toBe(true);
  const visibleSections = reader.locator(
    '[data-page-item]:not([aria-hidden="true"])',
  );
  await expect
    .poll(async () => {
      const lefts = await visibleSections.evaluateAll((sections) =>
        sections.map((section) =>
          Math.round(section.getBoundingClientRect().left),
        ),
      );
      return new Set(lefts).size;
    })
    .toBeGreaterThan(1);

  const chordLine = reader
    .locator(".song-section")
    .first()
    .locator(".song-line")
    .first();
  await expect(chordLine).toHaveClass(/chords-only/u);
  await expect(chordLine.locator(".lyric-segment")).toHaveCount(0);
  const chordSymbols = chordLine.locator(".chord-symbol");
  await expect(chordSymbols).toHaveCount(4);
  const chordLineGeometry = await chordLine.evaluate((line) => {
    const chord = line.querySelector<HTMLElement>(".chord-symbol");
    if (!chord) throw new Error("Chord-only line has no chord symbols");
    return {
      height: line.getBoundingClientRect().height,
      chordLineHeight: Number.parseFloat(getComputedStyle(chord).lineHeight),
    };
  });
  expect(chordLineGeometry.height).toBeLessThanOrEqual(
    chordLineGeometry.chordLineHeight * 1.1 + 0.5,
  );
  const chordGeometry = await chordSymbols.evaluateAll((symbols) => {
    const boxes = symbols.map((symbol) => symbol.getBoundingClientRect());
    const fontSize = Number.parseFloat(getComputedStyle(symbols[0]!).fontSize);
    return {
      fontSize,
      gaps: boxes.slice(1).map((box, index) => box.left - boxes[index]!.right),
    };
  });
  expect(
    chordGeometry.gaps.every(
      (gap) => gap >= chordGeometry.fontSize * 0.2 - 0.5,
    ),
  ).toBe(true);

  const word = reader.locator('.song-word[data-lyrics="world"]');
  await expect(word).toBeVisible();
  const wordTops = await word
    .locator(".lyric-segment")
    .evaluateAll((parts) =>
      parts.map((part) => part.getBoundingClientRect().top),
    );
  expect(Math.max(...wordTops) - Math.min(...wordTops)).toBeLessThanOrEqual(1);

  if (screenshotDirectory) {
    await page.screenshot({
      path: `${screenshotDirectory}/paged-song-1280x720.png`,
    });
  }

  const firstSection = reader.locator("#section-0");
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(2);
  await expect(firstSection).toHaveAttribute("aria-hidden", "true");
  await expect(firstSection).toHaveAttribute("inert", "");
  await page.keyboard.press("PageUp");
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(1);
  await page.keyboard.press("PageDown");
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(2);

  const pageBeforeSearch = (await pageInfo(pager)).current;
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog");
  await expect(search).toBeVisible();
  const searchInput = search.getByRole("searchbox");
  await search
    .locator(".overflow-y-auto")
    .dispatchEvent("touchmove", { bubbles: true });
  await expect(searchInput).not.toBeFocused();
  await page.keyboard.press("PageDown");
  await search.getByRole("button", { name: "Close", exact: true }).click();
  await expect(search).toHaveCount(0);
  await expect
    .poll(async () => (await pageInfo(pager)).current)
    .toBe(pageBeforeSearch);

  for (let attempts = 0; attempts < 20; attempts += 1) {
    if ((await pageInfo(pager)).current === 1) break;
    await page
      .getByRole("button", { name: "Previous page", exact: true })
      .click();
  }
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(1);
  await expectNoOffPageItemsAfterTransition(reader);

  await page.setViewportSize({ width: 320, height: 640 });
  await expect
    .poll(async () => (await pageInfo(pager)).count)
    .toBeGreaterThan(desktopPages);
  await expectNoPagerOverlap(reader);
  await expectNoOffPageItemIntersections(reader);
  const chordlessLine = reader
    .locator("#section-0 .song-line")
    .filter({ hasText: "Lanterns trace the winding road" });
  const chordlessGeometry = await chordlessLine.evaluate((line) => {
    const tops = Array.from(line.querySelectorAll<HTMLElement>(".song-word"))
      .map((word) => Math.round(word.getBoundingClientRect().top))
      .filter((top, index, rows) => rows.indexOf(top) === index)
      .sort((left, right) => left - right);
    const fontSize = Number.parseFloat(getComputedStyle(line).fontSize);
    return {
      rowCount: tops.length,
      gaps: tops.slice(1).map((top, index) => top - tops[index]!),
      fontSize,
    };
  });
  expect(chordlessGeometry.rowCount).toBeGreaterThan(1);
  expect(
    chordlessGeometry.gaps.every(
      (gap) => gap <= chordlessGeometry.fontSize * 1.7,
    ),
  ).toBe(true);
  await expect(chordlessLine.locator(".chord-segment")).toHaveCount(0);
  const phonePages = (await pageInfo(pager)).count;
  const phoneSections = reader.locator(
    '[data-page-item]:not([aria-hidden="true"])',
  );
  await expect
    .poll(async () => {
      const lefts = await phoneSections.evaluateAll((sections) =>
        sections.map((section) =>
          Math.round(section.getBoundingClientRect().left),
        ),
      );
      return new Set(lefts).size;
    })
    .toBe(1);
  await expect
    .poll(() =>
      songContent.evaluate((main) => main.scrollHeight <= main.clientHeight),
    )
    .toBe(true);
  const pagerBox = await pager.boundingBox();
  expect(pagerBox).not.toBeNull();
  expect(pagerBox!.x).toBeGreaterThanOrEqual(0);
  expect(pagerBox!.x + pagerBox!.width).toBeLessThanOrEqual(320);

  if (screenshotDirectory) {
    await page.screenshot({
      path: `${screenshotDirectory}/paged-song-320x640.png`,
    });
  }

  const gridRow = reader.locator(".song-grid");
  const gridPage = await gridRow.evaluate((row) =>
    Number(row.closest("[data-page-item]")?.getAttribute("data-page-index")),
  );
  for (
    let targetPage = (await pageInfo(pager)).current;
    targetPage <= gridPage;
    targetPage += 1
  ) {
    await page.getByRole("button", { name: "Next page", exact: true }).click();
  }
  await expect(gridRow).toBeVisible();
  await expect
    .poll(() =>
      gridRow.evaluate(
        (row) =>
          row.getBoundingClientRect().left >= 0 &&
          row.getBoundingClientRect().right <= 320,
      ),
    )
    .toBe(true);
  for (
    let targetPage = (await pageInfo(pager)).current;
    targetPage > 1;
    targetPage -= 1
  ) {
    await page
      .getByRole("button", { name: "Previous page", exact: true })
      .click();
  }

  const touchSession = await page.context().newCDPSession(page);
  await touchSession.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 280, y: 400, id: 1 }],
  });
  await touchSession.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: 60, y: 400, id: 1 }],
  });
  await touchSession.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await touchSession.detach();
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(2);
  await expectNoOffPageItemsAfterTransition(reader);
  const currentItem = reader
    .locator('[data-page-item]:not([aria-hidden="true"])')
    .first();
  const currentItemLeft = await currentItem.evaluate((item) =>
    Math.round(item.getBoundingClientRect().left),
  );
  await page.mouse.move(160, 300);
  await page.mouse.down();
  await page.mouse.move(400, 300);
  await page.mouse.up();
  await page.mouse.move(80, 300);
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(2);
  await expect
    .poll(async () =>
      currentItem.evaluate((item) =>
        Math.round(item.getBoundingClientRect().left),
      ),
    )
    .toBe(currentItemLeft);

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect
    .poll(async () => (await pageInfo(pager)).count)
    .toBeLessThan(phonePages);
  await expectNoOffPageItemIntersections(reader);
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  const fontSizeIncrease = page.getByRole("button", {
    name: "Font size +2",
    exact: true,
  });
  const pagesBeforeFontIncrease = (await pageInfo(pager)).count;
  const currentPageIndex = await reader.getAttribute("data-current-page");
  const firstItem = reader
    .locator(`[data-page-item][data-page-index="${currentPageIndex}"]`)
    .first();
  await expect(firstItem).toBeVisible();
  const firstItemId = await firstItem.getAttribute("id");
  if (!firstItemId) throw new Error("Current page has no first item id");
  const anchorItem = reader.locator(`[id="${firstItemId}"]`);
  for (let step = 0; step < 8; step += 1) await fontSizeIncrease.click();
  await expect
    .poll(async () => (await pageInfo(pager)).count)
    .toBeGreaterThan(pagesBeforeFontIncrease);
  await expect
    .poll(async () => {
      const shownPage = Number(await reader.getAttribute("data-current-page"));
      const anchorPage = Number(
        await anchorItem.getAttribute("data-page-index"),
      );
      return anchorPage === shownPage;
    })
    .toBe(true);
});

test("paging shortcuts preserve browser defaults and no-op page keys", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/paged-reader.cho"),
  );
  const reader = page.locator(".paged-view");
  await expect(reader).toBeVisible();
  await expect
    .poll(async () => Number(await reader.getAttribute("data-page-count")))
    .toBeGreaterThan(1);
  const pager = reader.locator(".paged-view-pager");

  const altArrowRightPrevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(altArrowRightPrevented).toBe(false);

  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(2);
  const shiftSpacePrevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", {
      key: " ",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(shiftSpacePrevented).toBe(true);
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(1);
  const spacePrevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(spacePrevented).toBe(true);
  await expect.poll(async () => (await pageInfo(pager)).current).toBe(2);

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  const singlePageReader = page.locator(".paged-view");
  await expect(singlePageReader).toBeVisible();
  await expect
    .poll(async () =>
      Number(await singlePageReader.getAttribute("data-page-count")),
    )
    .toBe(1);
  const pageDownPrevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", {
      key: "PageDown",
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(pageDownPrevented).toBe(false);
});

test("session pages follow live sections and return after local paging", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  try {
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 720 });
    await startSession(
      page,
      server,
      "Paged reader session",
      server.localUrl,
      "paged-reader.setlist.musicociel",
      "Long Paged Reader",
    );

    const leaderView = page.locator(".session-song .paged-view");
    const leaderPager = leaderView;
    await expect(leaderView.locator(".paged-view-pager")).toHaveCount(0);
    await expectNoOffPageItemIntersections(leaderView);
    const leaderSection = page.locator(
      ".session-song .song-section[aria-current='true']",
    );

    const desktopPages = (await sessionPageInfo(leaderPager)).count;
    if (screenshotDirectory) {
      await page.screenshot({
        path: `${screenshotDirectory}/paged-session-1280x720.png`,
      });
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await expect
      .poll(async () => (await sessionPageInfo(leaderPager)).count)
      .toBeGreaterThan(desktopPages);
    await expectNoOffPageItemIntersections(leaderView);
    if (screenshotDirectory) {
      await page.screenshot({
        path: `${screenshotDirectory}/paged-session-320x640.png`,
      });
    }
    await page.setViewportSize({ width: 1280, height: 720 });

    await openSessionActivity(page);
    const followLink = await createGuestPass(page, {
      label: "E2E paged reader follower",
      roles: ["follower"],
    });
    const followerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 1280, height: 720 },
    });
    contexts.push(followerContext);
    const follower = await joinSession(
      followerContext,
      server,
      followLink.secret,
      "Paged reader follower",
      { baseUrl: `http://musicociel-test.localhost:${server.port}` },
    );
    await waitForCurrentSong(follower, "Long Paged Reader");
    const followerPager = follower.locator(".session-song .paged-view");
    await expect(followerPager.locator(".paged-view-pager")).toHaveCount(0);

    await closeSessionPanelForTest(page);
    for (let step = 0; step < 64; step += 1) {
      if ((await sessionPageInfo(leaderPager)).current > 1) break;
      const previousSection = await leaderSection.getAttribute("id");
      await page.keyboard.press("PageDown");
      await expect
        .poll(async () => leaderSection.getAttribute("id"))
        .not.toBe(previousSection);
    }
    const leaderPage = (await sessionPageInfo(leaderPager)).current;
    expect(leaderPage).toBeGreaterThan(1);
    await expectNoOffPageItemsAfterTransition(leaderView);
    const liveSectionBeforeShiftSpace = await leaderSection.getAttribute("id");
    const sessionShiftSpacePrevented = await page.evaluate(() => {
      const event = new KeyboardEvent("keydown", {
        key: " ",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(sessionShiftSpacePrevented).toBe(true);
    await expect
      .poll(async () => leaderSection.getAttribute("id"))
      .not.toBe(liveSectionBeforeShiftSpace);
    const sessionSpacePrevented = await page.evaluate(() => {
      const event = new KeyboardEvent("keydown", {
        key: " ",
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(sessionSpacePrevented).toBe(true);
    await expect
      .poll(async () => leaderSection.getAttribute("id"))
      .toBe(liveSectionBeforeShiftSpace);
    await expect
      .poll(async () => (await sessionPageInfo(followerPager)).current)
      .toBe(leaderPage);

    await follower
      .getByRole("navigation", { name: "Session" })
      .getByRole("button", { name: "Next page", exact: true })
      .click();
    const notFollowing = follower.getByRole("button", {
      name: /Not following/u,
    });
    await expect(notFollowing).toBeVisible();
    await notFollowing.click();
    await expect(
      follower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => (await sessionPageInfo(followerPager)).current)
      .toBe(leaderPage);

    await follower
      .getByRole("navigation", { name: "Session" })
      .getByRole("button", { name: "Next page", exact: true })
      .click();
    await expect(notFollowing).toBeVisible();
    const localSection = follower
      .locator(
        '.session-song .song-section:not([aria-hidden="true"]):not([inert])',
      )
      .first();
    await expect(localSection).toBeInViewport();
    await localSection.click();
    await expect(notFollowing).toBeVisible();

    await follower
      .getByRole("button", { name: "Next song", exact: true })
      .click();
    await expect(
      follower.getByRole("heading", { name: "Amazing Grace", exact: true }),
    ).toBeVisible();
    await expect(
      follower.locator(".session-song .paged-view [role=group]"),
    ).toHaveCount(0);
    await follower
      .getByRole("button", { name: "Previous song", exact: true })
      .click();
    await expect(
      follower.getByRole("heading", {
        name: "Long Paged Reader",
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(async () => (await sessionPageInfo(followerPager)).current)
      .toBe(1);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("same-song plan entries keep followers on the live page", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await startSession(
      page,
      server,
      "Duplicate paged reader session",
      server.localUrl,
      "paged-reader-duplicates.setlist.musicociel",
      "Long Paged Reader",
    );

    const leaderPager = page.locator(".session-song .paged-view");
    await expect(leaderPager.locator(".paged-view-pager")).toHaveCount(0);
    await openSessionPanel(page);
    const secondRow = page.locator(".plan-row").nth(1);
    await secondRow
      .getByRole("button", { name: "Make current", exact: true })
      .click();
    await expect(page.locator(".session-song")).toHaveAttribute(
      "data-live-entry",
      "second-reader",
    );
    await closeSessionPanelForTest(page);

    await openSessionActivity(page);
    const followLink = await createGuestPass(page, {
      label: "E2E duplicate paged reader follower",
      roles: ["follower"],
    });
    const followerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 1280, height: 720 },
    });
    contexts.push(followerContext);
    const follower = await joinSession(
      followerContext,
      server,
      followLink.secret,
      "Duplicate paged reader follower",
      { baseUrl: `http://musicociel-test.localhost:${server.port}` },
    );
    await waitForCurrentSong(follower, "Long Paged Reader");
    const followerPager = follower.locator(".session-song .paged-view");
    await expect(followerPager.locator(".paged-view-pager")).toHaveCount(0);
    await closeSessionPanelForTest(page);

    const leaderSection = page.locator(
      ".session-song .song-section[aria-current='true']",
    );
    for (let step = 0; step < 64; step += 1) {
      if ((await sessionPageInfo(leaderPager)).current > 1) break;
      const previousSection = await leaderSection.getAttribute("id");
      await page.keyboard.press("PageDown");
      await expect
        .poll(async () => leaderSection.getAttribute("id"))
        .not.toBe(previousSection);
    }
    const leaderPage = (await sessionPageInfo(leaderPager)).current;
    expect(leaderPage).toBeGreaterThan(1);
    await expect
      .poll(async () => (await sessionPageInfo(followerPager)).current)
      .toBe(leaderPage);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

async function closeSessionPanelForTest(page: import("@playwright/test").Page) {
  await closeSessionActivity(page);
  const dialog = page.getByRole("dialog", { name: "Session", exact: true });
  if (await dialog.count()) {
    await dialog.locator("header").getByRole("button").click();
    await expect(dialog).toHaveCount(0);
  }
}

test("fragments long passages per viewport and follows every live fragment page", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/adaptive-reader.cho"),
    );
    const songReader = page.locator(".paged-view");
    const desktopPartCount = async () =>
      Number(
        await songReader
          .locator('[data-section-index="0"]')
          .first()
          .getAttribute("data-section-fragment-count"),
      );
    await expect(songReader).toBeVisible();
    await expect.poll(desktopPartCount).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    const desktopParts = await desktopPartCount();
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(desktopPartCount).toBeGreaterThan(desktopParts);
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect.poll(desktopPartCount).toBe(desktopParts);

    await authenticateAsAdmin(page, server);
    const roomId = await startSession(
      page,
      server,
      "Adaptive reader leader",
      server.localUrl,
      "adaptive-reader.setlist.musicociel",
      "Quiet Road",
    );

    const leaderReader = page.locator(".session-song .paged-view");
    await expect(leaderReader).toBeVisible();
    await leaderReader.locator('[data-section-index="0"]').first().click();
    await page
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    const leaderLineLimit = page.getByRole("group", {
      name: "Lines per slide",
    });
    const leaderLineValue = leaderLineLimit.locator("output");
    const decreaseLimit = leaderLineLimit.getByRole("button", {
      name: "Lines per slide −1",
      exact: true,
    });
    await expect(leaderLineValue).toHaveText("5");
    for (let step = 0; step < 3; step += 1) await decreaseLimit.click();
    await expect(leaderLineValue).toHaveText("2");
    await page
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    await expect
      .poll(() => leaderReader.locator('[data-section-index="5"]').count())
      .toBeGreaterThan(0);

    await page.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    for (let section = 1; section <= 5; section += 1) {
      await page.keyboard.press("PageDown");
      await expect(
        leaderReader.locator(
          `[data-section-index="${section}"][aria-current="true"]`,
        ),
      ).toBeVisible();
    }
    const projector = await page.context().newPage();
    await gotoApp(
      projector,
      appUrl(server.localUrl, "/projector", { room: roomId }),
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );
    await expect(
      projector.getByText("The distant hills hold the last morning mist", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      projector.getByText("Morning arrives across the open meadow", {
        exact: true,
      }),
    ).toHaveCount(0);
    await projector.close();

    await page
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    await leaderLineLimit
      .getByRole("button", { name: "Reset lines per slide", exact: true })
      .click();
    await expect(leaderLineValue).toHaveText("5");
    for (let step = 0; step < 5; step += 1) await decreaseLimit.click();
    await expect(leaderLineValue).toHaveText("Off");
    await page
      .getByRole("button", { name: "Display settings", exact: true })
      .click();

    await openSessionActivity(page);
    const followLink = await createGuestPass(page, {
      label: "E2E adaptive reader follower",
      roles: ["follower"],
    });
    const followerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 320, height: 640 },
    });
    contexts.push(followerContext);
    const follower = await joinSession(
      followerContext,
      server,
      followLink.secret,
      "Adaptive reader follower",
      { baseUrl: `http://musicociel-test.localhost:${server.port}` },
    );
    await waitForCurrentSong(follower, "Quiet Road");

    const followerReader = follower.locator(".session-song .paged-view");
    const followerPager = followerReader;
    const liveFragments = followerReader.locator('[data-section-index="0"]');
    await expect.poll(async () => liveFragments.count()).toBeGreaterThan(1);
    await expect(followerPager.locator(".paged-view-pager")).toHaveCount(0);
    await expect(liveFragments.first().locator("h2")).toHaveCount(1);
    await expect(liveFragments.nth(1).locator("h2")).toHaveCount(0);
    const currentPage = (await sessionPageInfo(followerPager)).current;
    await follower
      .getByRole("navigation", { name: "Session" })
      .getByRole("button", { name: "Next page", exact: true })
      .click();
    await expect
      .poll(async () => (await sessionPageInfo(followerPager)).current)
      .toBe(currentPage + 1);
    await expect
      .poll(async () =>
        followerReader
          .locator(`[data-section-index="0"][data-page-index="${currentPage}"]`)
          .count(),
      )
      .toBeGreaterThan(0);
    await expect(
      follower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
    const selectedFragmentPage = (await sessionPageInfo(followerPager)).current;
    await followerReader
      .locator(
        `[data-section-index="0"][data-page-index="${selectedFragmentPage - 1}"]`,
      )
      .click();
    await expect
      .poll(async () => (await sessionPageInfo(followerPager)).current)
      .toBe(selectedFragmentPage);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("controllers page through adaptive live fragments", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/adaptive-reader.cho"),
  );
  await authenticateAsAdmin(page, server);
  await startSession(
    page,
    server,
    "Adaptive fragment controller",
    server.localUrl,
    "adaptive-reader.setlist.musicociel",
    "Quiet Road",
  );

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .locator("#header-more-menu")
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  const lineLimit = page.getByRole("group", { name: "Lines per slide" });
  await expect(lineLimit.locator("output")).toHaveText("5");
  const decreaseLimit = lineLimit.getByRole("button", {
    name: "Lines per slide −1",
    exact: true,
  });
  for (let step = 0; step < 5; step += 1) await decreaseLimit.click();
  await expect(lineLimit.locator("output")).toHaveText("Off");

  const reader = page.locator(".session-song .paged-view");
  const liveFragments = reader.locator('[data-section-index="0"]');
  await expect(reader).toBeVisible();
  await expect.poll(async () => liveFragments.count()).toBeGreaterThan(1);
  await expect(reader.locator(".paged-view-pager")).toHaveCount(0);

  const initialPage = (await sessionPageInfo(reader)).current;
  await page
    .getByRole("navigation", { name: "Session" })
    .getByRole("button", { name: "Next page", exact: true })
    .click();
  await expect
    .poll(async () => (await sessionPageInfo(reader)).current)
    .toBe(initialPage + 1);
  const nextPage = (await sessionPageInfo(reader)).current - 1;
  await expect(
    reader.locator(`[data-section-index="0"][data-page-index="${nextPage}"]`),
  ).toBeVisible();

  await page
    .getByRole("navigation", { name: "Session" })
    .getByRole("button", { name: "Previous page", exact: true })
    .click();
  await expect
    .poll(async () => (await sessionPageInfo(reader)).current)
    .toBe(initialPage);
  const previousPage = (await sessionPageInfo(reader)).current - 1;
  await expect(
    reader.locator(
      `[data-section-index="0"][data-page-index="${previousPage}"]`,
    ),
  ).toBeVisible();
});

test("setlist song view paginates and turns pages", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/paged-reader.setlist.musicociel"),
  );
  const rows = page.locator(".plan-row");
  await expect(rows.first()).toBeVisible();
  await rows.first().locator("button").first().click();

  const reader = page.locator(".paged-view");
  await expect(reader).toBeVisible();
  await expect
    .poll(async () => Number(await reader.getAttribute("data-page-count")))
    .toBeGreaterThan(1);
  await expect(reader.locator(".paged-view-pager")).toHaveCount(0);

  const nextPage = page.getByRole("button", { name: "Next page", exact: true });
  await expect(nextPage).toBeVisible();
  await nextPage.click();
  await expect
    .poll(async () => Number(await reader.getAttribute("data-current-page")))
    .toBe(1);

  await page.keyboard.press("PageDown");
  await expect
    .poll(async () => Number(await reader.getAttribute("data-current-page")))
    .toBe(2);

  await page.keyboard.press("PageUp");
  await expect
    .poll(async () => Number(await reader.getAttribute("data-current-page")))
    .toBe(1);

  const previousPage = page.getByRole("button", {
    name: "Previous page",
    exact: true,
  });
  await previousPage.click();
  await expect
    .poll(async () => Number(await reader.getAttribute("data-current-page")))
    .toBe(0);

  const currentItems = reader.locator('[data-page-item][data-page-index="0"]');
  await expect(currentItems.first()).toBeVisible();
});
