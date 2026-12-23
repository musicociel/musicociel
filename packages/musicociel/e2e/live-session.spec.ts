import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  addSongToSessionPlan,
  closeSessionPanel,
  createAccessLink,
  desktopViewport,
  expectPageFits,
  joinSession,
  openAccessLinks,
  openSessionPanel,
  phoneViewport,
  redeemServerLink,
  startSession,
  waitForCurrentSong,
} from "./helpers.js";

test("builds sessions from the pinned setlist revision", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E pinned setlist admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);

  let mutableSetlistRead = false;
  await page.route(
    "**/api/libraries/e2e/files/e2e.setlist.musicociel*",
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      mutableSetlistRead = true;
      await route.fulfill({
        status: 200,
        contentType: "text/plain",
        body: [
          "format: musicociel/1",
          "type: setlist",
          "title: Changed setlist",
          "entries:",
          "  - id: changed",
          "    extends: be-thou-my-vision.cho",
          "",
        ].join("\n"),
      });
    },
  );

  await startSession(page, server, "Pinned setlist");
  expect(mutableSetlistRead).toBe(false);
});

test("live song and slide controls preserve local browsing", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E live session admin",
    rights: ["admin", "edit", "createSessions"],
  });
  const leaderContext = await browser.newContext({
    serviceWorkers: "allow",
    viewport: desktopViewport,
  });
  contexts.push(leaderContext);

  try {
    const leader = await leaderContext.newPage();
    await redeemServerLink(leader, server, adminLink.secret);
    await startSession(leader, server, "Live leader");
    await leader.getByRole("button", { name: "Settings" }).click();
    const capoDecrease = leader.getByRole("button", { name: "Capo −1" });
    await capoDecrease.click();
    await capoDecrease.click();
    await expect(
      leader.locator(".session-song .chord-symbol").first(),
    ).toHaveText("A");
    await leader.getByRole("button", { name: "Settings" }).click();

    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const followLink = await createAccessLink(leader, {
      label: "E2E live follow",
      preset: "follow",
    });
    const slidesLink = await createAccessLink(leader, {
      label: "E2E live slides",
      preset: "slides",
    });
    const followerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    const slidesContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(followerContext, slidesContext);
    const follower = await joinSession(
      followerContext,
      server,
      followLink.secret,
      "Live follower",
    );
    const slideController = await joinSession(
      slidesContext,
      server,
      slidesLink.secret,
      "Live slide controller",
    );
    await expect(
      follower.getByRole("button", { name: "Next slide" }),
    ).toHaveCount(0);
    await expect(
      slideController.getByRole("button", { name: "Next slide" }),
    ).toBeEnabled();
    await expect(
      leader.locator(".session-song .song-section[role='button']").first(),
    ).toBeVisible();
    await expect(
      slideController
        .locator(".session-song .song-section[role='button']")
        .first(),
    ).toBeVisible();
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveCount(1);
    await expect(
      follower.getByRole("button", { name: "Current section" }),
    ).toHaveCount(0);
    await slideController
      .locator(".session-song .song-section[role='button']")
      .nth(1)
      .locator(".song-line")
      .first()
      .click();
    await expect(
      leader.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveAttribute("id", "section-1");
    const keyboardSection = slideController
      .locator(".session-song .song-section[role='button']")
      .first();
    await expect(keyboardSection).toHaveAttribute("tabindex", "0");
    await expect(keyboardSection).toHaveAttribute(
      "aria-label",
      /Select section/u,
    );
    await keyboardSection.focus();
    await keyboardSection.press("Enter");
    await expect(
      leader.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveAttribute("id", "section-0");
    const sharedSectionId = await leader
      .locator(".session-song .song-section[aria-current='true']")
      .getAttribute("id");
    await openSessionPanel(slideController);
    await slideController
      .getByRole("tab", { name: "Songs", exact: true })
      .focus();
    await slideController.keyboard.press("PageDown");
    await expect(
      leader.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveAttribute("id", sharedSectionId ?? "");
    await closeSessionPanel(slideController);
    await slideController.setViewportSize({ width: 390, height: 420 });
    await slideController.locator(".session-song").hover();
    await slideController.mouse.wheel(0, 2000);
    await expect(
      slideController.getByRole("button", { name: "Current section" }),
    ).toBeVisible();
    await slideController.getByRole("button", { name: "Next slide" }).click();
    await expect(
      slideController.getByRole("button", { name: "Current section" }),
    ).toHaveCount(0);
    await slideController.setViewportSize(desktopViewport);

    await leader.getByRole("tab", { name: "Songs", exact: true }).click();
    const originalPlanCount = await leader.locator(".plan-row").count();
    await addSongToSessionPlan(leader, "Swing Low");
    await expect(leader.locator(".plan-row")).toHaveCount(
      originalPlanCount + 1,
    );

    await closeSessionPanel(leader);
    await leader.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await leader.keyboard.press("ArrowRight");
    await expect(
      leader.getByRole("button", { name: "Current song", exact: true }),
    ).toBeVisible();
    await expect(
      leader.getByRole("button", { name: "Make current", exact: true }),
    ).toBeVisible();
    await expect(
      leader.getByRole("button", { name: "Make current", exact: true }),
    ).toHaveAttribute("title", "Make current");
    await expect(leader.getByRole("button", { name: /Now:/ })).toHaveCount(0);
    await leader.setViewportSize(phoneViewport);
    await expectPageFits(leader);
    const liveControls = leader.locator("nav").filter({
      has: leader.getByRole("button", {
        name: "Previous song",
        exact: true,
      }),
    });
    await expect
      .poll(() =>
        liveControls.evaluate((nav) => nav.scrollWidth <= nav.clientWidth),
      )
      .toBe(true);
    await leader.setViewportSize(desktopViewport);
    await leader
      .getByRole("button", { name: "Current song", exact: true })
      .click();

    const liveEntryBeforeBrowse = await follower
      .locator(".session-song")
      .getAttribute("data-live-entry");
    await follower.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await follower.keyboard.press("ArrowRight");
    await expect
      .poll(() =>
        follower.locator(".session-song").getAttribute("data-viewed-entry"),
      )
      .not.toBe(liveEntryBeforeBrowse);
    await expect(follower.locator(".session-song")).toHaveAttribute(
      "data-live-entry",
      liveEntryBeforeBrowse ?? "",
    );
    await expect(
      follower.getByRole("button", { name: "Current song", exact: true }),
    ).toBeVisible();

    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Songs", exact: true }).click();
    const makeCurrent = leader
      .locator(".plan-row")
      .nth(2)
      .getByRole("button", { name: "Make current", exact: true });
    await makeCurrent.click();
    const liveEntryAfterMakeCurrent = await leader
      .locator(".session-song")
      .getAttribute("data-live-entry");
    const viewedEntryAfterBrowse = await follower
      .locator(".session-song")
      .getAttribute("data-viewed-entry");
    await expect
      .poll(() =>
        follower.locator(".session-song").getAttribute("data-live-entry"),
      )
      .toBe(liveEntryAfterMakeCurrent);
    await expect(follower.locator(".session-song")).toHaveAttribute(
      "data-viewed-entry",
      viewedEntryAfterBrowse ?? "",
    );
    await follower
      .getByRole("button", { name: "Current song", exact: true })
      .click();
    await expect(follower.locator(".session-song")).toHaveAttribute(
      "data-viewed-entry",
      liveEntryAfterMakeCurrent ?? "",
    );

    await closeSessionPanel(leader);
    await openSessionPanel(follower);
    await follower.getByRole("tab", { name: "Songs", exact: true }).click();
    await follower
      .locator(".plan-row")
      .nth(1)
      .locator("button")
      .first()
      .click();
    await expect
      .poll(() =>
        follower.locator(".session-song").getAttribute("data-viewed-entry"),
      )
      .not.toBe(liveEntryAfterMakeCurrent);
    await closeSessionPanel(follower);
    await expect(
      follower.locator(".session-song .song-section").first(),
    ).toBeVisible();
    await expect(
      follower.locator(".session-song .song-section[role='button']"),
    ).toHaveCount(0);
    await expect(
      follower.locator(".session-song .song-section.selectable"),
    ).toHaveCount(0);
    await expect(
      follower.locator(".session-song .song-section.active"),
    ).toHaveCount(0);
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveCount(0);

    await follower
      .getByRole("button", { name: "Current song", exact: true })
      .click();

    const liveEntryBeforeControllerBrowse = await slideController
      .locator(".session-song")
      .getAttribute("data-live-entry");
    await slideController.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await slideController.keyboard.press("ArrowLeft");
    await expect
      .poll(() =>
        slideController
          .locator(".session-song")
          .getAttribute("data-viewed-entry"),
      )
      .not.toBe(liveEntryBeforeControllerBrowse);
    await expect(
      slideController.locator(".session-song .song-section").first(),
    ).toBeVisible();
    await expect(
      slideController.locator(".session-song .song-section[role='button']"),
    ).toHaveCount(0);
    await expect(
      slideController.locator(".session-song .song-section.selectable"),
    ).toHaveCount(0);
    await expect(
      slideController.locator(".session-song .song-section.active"),
    ).toHaveCount(0);
    await expect(
      slideController.locator(
        ".session-song .song-section[aria-current='true']",
      ),
    ).toHaveCount(0);
    await expect(slideController.locator(".session-song")).toHaveAttribute(
      "data-live-entry",
      liveEntryBeforeControllerBrowse ?? "",
    );
    await expect(leader.locator(".session-song")).toHaveAttribute(
      "data-live-entry",
      liveEntryBeforeControllerBrowse ?? "",
    );
    await slideController
      .getByRole("button", { name: "Current song", exact: true })
      .click();

    await leader.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await leader.keyboard.press("ArrowLeft");
    const leaderBrowsedSection = leader
      .locator(".session-song .song-section[role='button']")
      .nth(1);
    await expect(leaderBrowsedSection).toBeVisible();
    const leaderSectionId = await leaderBrowsedSection.getAttribute("id");
    await leaderBrowsedSection.locator(".song-line").first().click();
    await expect(leader.locator(".session-song")).toHaveAttribute(
      "data-live-entry",
      (await leader
        .locator(".session-song")
        .getAttribute("data-viewed-entry")) ?? "",
    );
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveAttribute("id", leaderSectionId ?? "");

    await follower.setViewportSize({ width: 390, height: 420 });
    await follower.locator(".session-song").hover();
    await follower.mouse.wheel(0, 2000);
    await expect(
      follower.getByRole("button", { name: "Current section" }),
    ).toBeVisible();
    const followerSlideBefore = await follower
      .locator(".session-song .song-section.active")
      .first()
      .getAttribute("id");
    await slideController.getByRole("button", { name: "Next slide" }).click();
    await expect
      .poll(() =>
        follower
          .locator(".session-song .song-section.active")
          .first()
          .getAttribute("id"),
      )
      .not.toBe(followerSlideBefore);
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveCount(1);
    await follower.getByRole("button", { name: "Current section" }).click();
    await expect(
      follower.getByRole("button", { name: "Current section" }),
    ).toHaveCount(0);
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toBeInViewport();
    await waitForCurrentSong(leader, /Be Thou/i);
    await leader.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await leader.keyboard.press("ArrowRight");
    await expect(
      leader.getByRole("button", { name: "Make current", exact: true }),
    ).toBeVisible();
    await leader
      .getByRole("button", { name: "Make current", exact: true })
      .click();
    await expect(
      leader.getByRole("button", { name: "Current song", exact: true }),
    ).toHaveCount(0);
    await waitForCurrentSong(leader, /All creatures/i);

    await leader.setViewportSize({ width: 390, height: 844 });
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Songs", exact: true }).click();
    const planRow = leader
      .locator(".plan-row")
      .filter({ hasText: "Amazing Grace" });
    const rowActions = planRow.locator('summary[aria-label="Actions"]');
    await expect(rowActions).toBeVisible();
    await rowActions.click();
    const drawerMakeCurrent = planRow.getByRole("button", {
      name: "Make current",
      exact: true,
    });
    await expect(drawerMakeCurrent).toBeVisible();
    await expect(drawerMakeCurrent).toHaveAttribute("title", "Make current");
    await drawerMakeCurrent.click();
    await expect(planRow).toHaveAttribute("data-live", "true");
    await closeSessionPanel(leader);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
