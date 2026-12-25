import type { BrowserContext, Page } from "@playwright/test";
import { join } from "node:path";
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
  setPseudo,
  startSession,
  waitForConnection,
  waitForCurrentSong,
} from "./helpers.js";

test("empty sessions reset key and capo before the first song", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E empty-session reset admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await page.goto(`${server.localUrl}/session/new?library=e2e`);
  await setPseudo(page, "Empty-session reset leader");
  await waitForConnection(page, true);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const key = page.getByRole("combobox", { name: "Key", exact: true });
  const capo = page.locator('[data-control-value="capo"]');
  await page.getByRole("button", { name: "Key +1", exact: true }).click();
  await expect(key).toHaveValue("1");
  await page
    .getByRole("button", { name: "Reset to session key", exact: true })
    .click();
  await expect(key).toHaveValue("0");
  await page.getByRole("button", { name: "Capo +1", exact: true }).click();
  await expect(capo).toHaveText("1");
  await page
    .getByRole("button", { name: "Reset to session capo", exact: true })
    .click();
  await expect(capo).toHaveText("0");

  await page.getByRole("button", { name: "Hide display settings" }).click();
  await openSessionPanel(page);
  await page.getByRole("button", { name: "Add song", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Amazing Grace");
  const amazingGrace = search
    .locator("li")
    .filter({ hasText: "Amazing Grace" });
  await expect(amazingGrace).toBeVisible();
  await amazingGrace
    .getByRole("button", { name: "Add and make current", exact: true })
    .click();
  await waitForCurrentSong(page, "Amazing Grace");
  await closeSessionPanel(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(key).toHaveValue("0");
  await expect(capo).toHaveText("0");
});

test("a newer current-song choice wins over a delayed plan acknowledgement", async ({
  page,
  server,
}) => {
  let holdPlanAcks = false;
  const heldPlanAcks: string[] = [];
  let releasePlanAcks: (() => void) | undefined;
  await page.routeWebSocket("**/ws", (route) => {
    const serverSocket = route.connectToServer();
    route.onMessage((message) => serverSocket.send(message));
    serverSocket.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as { type?: string };
      if (holdPlanAcks && parsed.type === "plan") {
        heldPlanAcks.push(String(message));
        return;
      }
      route.send(message);
    });
    releasePlanAcks = () => {
      for (const message of heldPlanAcks.splice(0)) route.send(message);
    };
  });

  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E delayed plan acknowledgement admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Delayed plan acknowledgement");
  await waitForCurrentSong(page);
  await openSessionPanel(page);
  const currentTitle = await page.locator(".session-topbar h1").textContent();
  if (!currentTitle) throw new Error("Current song title is missing");

  holdPlanAcks = true;
  await page.getByRole("button", { name: "Add song", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Chord Style");
  const addedSong = search.locator("li").filter({ hasText: "Chord Style" });
  await expect(addedSong).toBeVisible();
  await addedSong
    .getByRole("button", { name: "Add and make current", exact: true })
    .click();
  await expect.poll(() => heldPlanAcks.length).toBeGreaterThan(0);

  const newerTitle = page.locator(".session-topbar h1");
  const newerRow = page
    .locator(".plan-row")
    .filter({ hasText: "Be Thou My Vision" });
  await expect(newerRow).toBeVisible();
  await newerRow
    .getByRole("button", { name: "Make current", exact: true })
    .click();
  await expect(newerTitle).toHaveText("Be Thou My Vision");

  if (!releasePlanAcks)
    throw new Error("Plan acknowledgement interceptor was not initialized");
  releasePlanAcks();
  await expect(newerTitle).toHaveText("Be Thou My Vision");
});

test("sets the slide line limit before a live song exists", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E empty session admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);

  await page.goto(`${server.localUrl}/session/new?library=e2e`);
  await setPseudo(page, "Empty session leader");
  await waitForConnection(page, true);
  await expect(page.locator(".session-song")).toHaveAttribute(
    "data-live-entry",
    "",
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();

  const lineLimit = page.getByRole("group", {
    name: "Lines per slide",
    exact: true,
  });
  await expect(lineLimit.locator("output")).toHaveText("5");
  await lineLimit
    .getByRole("button", { name: "Lines per slide +1", exact: true })
    .click();
  await expect(lineLimit.locator("output")).toHaveText("6");
});

test("unlabeled paragraphs use numbered section-title fallbacks", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E paragraph session admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(
    page,
    server,
    "Paragraph section leader",
    server.localUrl,
    "unlabeled-paragraph.setlist.musicociel",
    "This section has no generated heading.",
  );

  const section = page.locator(".session-song .song-section").first();
  await expect(section).toHaveAttribute("aria-label", /Section 1/u);
  await expect(section.locator("h2")).toHaveCount(0);
  await expect(section).toContainText("This section has no generated heading.");
});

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

test("live song and slide controls update followers", async ({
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
    await startSession(
      leader,
      server,
      "Live leader",
      server.localUrl,
      "paged-reader.setlist.musicociel",
      "Long Paged Reader",
    );
    const leaderNav = leader.getByRole("navigation", { name: "Session" });
    const initialLeaderControls = await leaderNav
      .locator("button")
      .evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label")),
      );
    expect(initialLeaderControls.slice(0, 4)).toEqual([
      "Previous song",
      "Next song",
      "Previous page",
      "Next page",
    ]);
    expect(initialLeaderControls.at(-1)).toContain("Long Paged Reader");
    await expect(
      leaderNav.locator("span").filter({ hasText: /^\d+\/\d+$/u }),
    ).toHaveCount(2);
    await expect(leaderNav.locator("button").last()).toHaveText("");
    const leaderSyncButton = leader.locator(
      ".session-topbar button[aria-pressed]",
    );
    await expect(leaderSyncButton).toHaveAttribute("aria-pressed", "true");
    expect(
      await leaderSyncButton.evaluate(
        (button) => getComputedStyle(button).cursor,
      ),
    ).toBe("pointer");
    expect(["default", "not-allowed"]).toContain(
      await leaderNav
        .getByRole("button", { name: "Previous song", exact: true })
        .evaluate((button) => getComputedStyle(button).cursor),
    );
    await leader.getByRole("button", { name: "Settings", exact: true }).click();
    const capoDecrease = leader.getByRole("button", { name: "Capo −1" });
    await capoDecrease.click();
    await capoDecrease.click();
    await expect(
      leader.locator(".session-song .chord-symbol").first(),
    ).toHaveText("B");
    await leader.getByRole("button", { name: "Settings", exact: true }).click();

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
    const guestBaseUrl = `http://musicociel-test.localhost:${server.port}`;
    const follower = await joinSession(
      followerContext,
      server,
      followLink.secret,
      "Live follower",
      { baseUrl: guestBaseUrl },
    );
    const slideController = await joinSession(
      slidesContext,
      server,
      slidesLink.secret,
      "Live slide controller",
      { baseUrl: guestBaseUrl },
    );
    const followerNav = follower.getByRole("navigation", { name: "Session" });
    const followerControls = await followerNav
      .locator("button")
      .evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label")),
      );
    expect(followerControls.slice(0, 4)).toEqual([
      "Previous song",
      "Next song",
      "Previous page",
      "Next page",
    ]);
    await expect(
      follower.locator(".session-topbar button[aria-pressed]"),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      followerNav.getByRole("button", { name: "Previous slide" }),
    ).toHaveCount(0);
    await expect(
      followerNav.getByRole("button", { name: "Make current" }),
    ).toHaveCount(0);
    await expect(
      follower.getByRole("button", { name: "Next slide" }),
    ).toHaveCount(0);
    await expect(
      slideController.getByRole("button", { name: "Next slide" }),
    ).toHaveCount(0);
    await expect(
      leader.locator(".session-song .song-section[role='button']").first(),
    ).toBeVisible();
    expect(
      await leader
        .locator(".session-song .song-section[role='button']")
        .first()
        .evaluate((section) => getComputedStyle(section).cursor),
    ).toBe("pointer");
    await expect(
      slideController
        .locator(".session-song .song-section[role='button']")
        .first(),
    ).toBeVisible();
    const liveFragments = follower.locator(
      ".session-song .song-section[aria-current='true']",
    );
    await expect.poll(() => liveFragments.count()).toBeGreaterThan(0);
    const activeSectionIndexes = await liveFragments.evaluateAll(
      (sections) =>
        new Set(
          sections.map((section) => section.getAttribute("data-section-index")),
        ).size,
    );
    expect(activeSectionIndexes).toBe(1);
    await expect(
      follower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
    await follower
      .locator(".session-song .song-section")
      .nth(1)
      .locator(".song-line")
      .first()
      .click();
    await expect(
      follower.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveAttribute("id", "section-0");
    await follower
      .getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      })
      .click();
    await expect(
      follower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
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
    await slideController.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    const liveEntryBeforeLocalBrowse = await slideController
      .locator(".session-song")
      .getAttribute("data-live-entry");
    await slideController.keyboard.press("ArrowDown");
    await expect
      .poll(() =>
        slideController
          .locator(".session-song")
          .getAttribute("data-viewed-entry"),
      )
      .not.toBe(liveEntryBeforeLocalBrowse);
    await expect(
      slideController.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();
    const notFollowing = slideController.getByRole("button", {
      name: "Not following — tap to follow",
      exact: true,
    });
    await expect(notFollowing).toBeVisible();
    await notFollowing.click();
    await expect(
      slideController.getByRole("button", { name: "Following", exact: true }),
    ).toBeEnabled();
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
    await leader.keyboard.press("ArrowDown");
    await expect(
      leader.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();
    await expect(leaderNav.locator("button").last()).toContainText(
      "Long Paged Reader",
    );
    await expect(
      leaderNav.getByRole("button", { name: "Make current", exact: true }),
    ).toHaveCount(0);
    await expect(leader.getByRole("button", { name: /Now:/ })).toHaveCount(0);
    await leader.setViewportSize({ width: 320, height: 640 });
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
      .getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      })
      .click();
    await expect(
      leader.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();

    const liveEntryBeforeBrowse = await follower
      .locator(".session-song")
      .getAttribute("data-live-entry");
    await follower.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await follower.keyboard.press("ArrowDown");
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
      follower.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();

    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Songs", exact: true }).click();
    const viewedEntryAfterBrowse = await follower
      .locator(".session-song")
      .getAttribute("data-viewed-entry");
    await leader
      .locator(".plan-row")
      .nth(1)
      .getByRole("button", { name: "Make current", exact: true })
      .click();
    await expect
      .poll(() =>
        follower.locator(".session-song").getAttribute("data-live-entry"),
      )
      .toBe(viewedEntryAfterBrowse);
    await leader
      .locator(".plan-row")
      .nth(2)
      .getByRole("button", { name: "Make current", exact: true })
      .click();
    const liveEntryAfterMakeCurrent = await leader
      .locator(".session-song")
      .getAttribute("data-live-entry");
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
      .getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      })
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
    const locallySelectableSections = follower.locator(
      ".session-song .song-section[role='button']",
    );
    await expect(locallySelectableSections).toHaveCount(4);
    await expect(
      follower.locator(".session-song .song-section.selectable"),
    ).toHaveCount(4);
    await locallySelectableSections
      .first()
      .locator(".song-line")
      .first()
      .click();
    await expect(
      follower.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      follower.locator(".session-song .song-section.active"),
    ).toHaveCount(0);
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveCount(0);

    await follower
      .getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      })
      .click();

    const liveEntryBeforeControllerBrowse = await slideController
      .locator(".session-song")
      .getAttribute("data-live-entry");
    await slideController.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await slideController.keyboard.press("ArrowUp");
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
    const slideControllerSections = slideController.locator(
      ".session-song .song-section[role='button']",
    );
    await expect(slideControllerSections).toHaveCount(4);
    await slideControllerSections.first().locator(".song-line").first().click();
    await expect(
      slideController.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();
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
      .getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      })
      .click();

    await leader.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await leader.keyboard.press("ArrowLeft");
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

    await leader.setViewportSize({ width: 390, height: 844 });
    await openSessionPanel(leader);
    const planRow = leader
      .locator(".plan-row")
      .filter({ hasText: "Long Paged Reader" });
    const rowActions = planRow.getByRole("button", { name: "Actions" });
    await expect(rowActions).toBeVisible();
    await rowActions.click();
    const drawerMakeCurrent = planRow.getByRole("button", {
      name: "Make current",
      exact: true,
    });
    await expect(drawerMakeCurrent).toBeVisible();
    await expect(drawerMakeCurrent).toHaveText("Make current");
    await drawerMakeCurrent.click();
    await expect(planRow).toHaveAttribute("data-live", "true");
    await closeSessionPanel(leader);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("external search actions update the offline session snapshot", async ({
  page,
  server,
}) => {
  const room = await startSession(page, server, "External search snapshot");
  const initialLiveEntry = await page.evaluate((sessionRoom) => {
    const stored = localStorage.getItem(`musicociel.session.${sessionRoom}`);
    return stored
      ? (JSON.parse(stored) as { state?: { entry?: string } | null }).state
          ?.entry
      : undefined;
  }, room);
  await page.goto(server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Chord Style");
  const result = search.locator("li").filter({ hasText: "Chord Style" });
  await expect(result).toBeVisible();
  await result.getByRole("button", { name: "Add and make current" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Added to" }),
  ).toBeVisible();

  const snapshot = await page.evaluate((sessionRoom) => {
    const stored = localStorage.getItem(`musicociel.session.${sessionRoom}`);
    return stored
      ? (JSON.parse(stored) as {
          plan?: Array<{ id: string }>;
          state?: { entry?: string } | null;
        })
      : null;
  }, room);
  expect(snapshot?.state?.entry).not.toBe(initialLiveEntry);
  expect(
    snapshot?.plan?.some((entry) => entry.id === snapshot.state?.entry),
  ).toBe(true);
});

test("session navigation uses pages, songs, and live-slide boundaries", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E session navigation admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(
    page,
    server,
    "Session navigation",
    server.localUrl,
    "paged-reader.setlist.musicociel",
    "Long Paged Reader",
  );
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Songs", exact: true }).click();
  await addSongToSessionPlan(page, "Swing Low");
  await closeSessionPanel(page);

  const reader = page.locator(".session-song .paged-view");
  await expect
    .poll(async () => Number(await reader.getAttribute("data-page-count")))
    .toBeGreaterThan(1);
  const nav = page.getByRole("navigation", { name: "Session" });
  const panelToggle = nav.locator('button[aria-controls="session-panel"]');
  await expect(
    nav.getByRole("button", { name: /^(?:Following|Not following)/u }),
  ).toHaveCount(0);
  await expect(panelToggle).toHaveAttribute(
    "aria-label",
    /Long Paged Reader.*\d+\/\d+/u,
  );
  const pageCounter = nav
    .locator("span")
    .filter({ hasText: /^\d+\/\d+$/u })
    .nth(1);
  const expectVisibleSongAndSynchronizedCounter = async () => {
    const visibleLyrics = reader.locator(
      '[data-page-item]:not([aria-hidden="true"]) .song-line:not(.chords-only)',
    );
    await expect(visibleLyrics.first()).toBeVisible();
    const bounds = await visibleLyrics.first().boundingBox();
    const viewport = page.viewportSize();
    expect(bounds).not.toBeNull();
    if (bounds && viewport) {
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
    }
    await expect
      .poll(async () => {
        const pageCount = Number(await reader.getAttribute("data-page-count"));
        const currentPage =
          Number(await reader.getAttribute("data-current-page")) + 1;
        return (
          (await pageCounter.textContent())?.trim() ===
          `${currentPage}/${pageCount}`
        );
      })
      .toBe(true);
  };
  const initialLiveEntry = await page
    .locator(".session-song")
    .getAttribute("data-live-entry");
  const initialPage = await reader.getAttribute("data-current-page");
  const screenshotDir = process.env.MUSICOCIEL_NAV_SHOTS;
  const captureNavigationView = async (view: "live" | "other") => {
    if (!screenshotDir) return;
    for (const size of [{ width: 320, height: 640 }, desktopViewport]) {
      await page.setViewportSize(size);
      await expectVisibleSongAndSynchronizedCounter();
      await expectPageFits(page);
      await page.screenshot({
        path: join(
          screenshotDir,
          `session-nav-${view}-${size.width}x${size.height}.png`,
        ),
      });
    }
    await page.setViewportSize(desktopViewport);
  };
  await expect(reader.locator(".paged-view-pager")).toHaveCount(0);
  await expectVisibleSongAndSynchronizedCounter();
  await captureNavigationView("live");
  await nav.getByRole("button", { name: "Next song", exact: true }).click();
  await expect
    .poll(() => page.locator(".session-song").getAttribute("data-viewed-entry"))
    .not.toBe(initialLiveEntry);
  await expectVisibleSongAndSynchronizedCounter();
  await nav.getByRole("button", { name: "Previous song", exact: true }).click();
  await expect(page.locator(".session-song")).toHaveAttribute(
    "data-viewed-entry",
    initialLiveEntry ?? "",
  );
  await expectVisibleSongAndSynchronizedCounter();
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => reader.getAttribute("data-current-page"))
    .not.toBe(initialPage);
  await page.keyboard.press("ArrowLeft");
  await expect(reader).toHaveAttribute("data-current-page", initialPage ?? "0");

  await page.keyboard.press("End");
  await expect(reader).toHaveAttribute(
    "data-current-page",
    String(Number(await reader.getAttribute("data-page-count")) - 1),
  );
  await page.keyboard.press("Home");
  await expect(reader).toHaveAttribute("data-current-page", "0");

  await dispatchSwipe(page, "left", true);
  await expect(reader).toHaveAttribute("data-current-page", "1");
  await expect(page.locator(".session-song")).toHaveAttribute(
    "data-live-entry",
    initialLiveEntry ?? "",
  );
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => page.locator(".session-song").getAttribute("data-viewed-entry"))
    .not.toBe(initialLiveEntry);
  await expect(page.locator(".session-song")).toHaveAttribute(
    "data-live-entry",
    initialLiveEntry ?? "",
  );
  await expect(panelToggle).toContainText("Long Paged Reader");
  await expectVisibleSongAndSynchronizedCounter();
  await captureNavigationView("other");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".session-song")).toHaveAttribute(
    "data-viewed-entry",
    initialLiveEntry ?? "",
  );

  await dispatchSwipe(page, "up", true);
  await expect
    .poll(() => page.locator(".session-song").getAttribute("data-viewed-entry"))
    .not.toBe(initialLiveEntry);
  await expectVisibleSongAndSynchronizedCounter();
  await dispatchSwipe(page, "down", true);
  await expect(page.locator(".session-song")).toHaveAttribute(
    "data-viewed-entry",
    initialLiveEntry ?? "",
  );
  await expectVisibleSongAndSynchronizedCounter();
  await page.keyboard.press("Home");
  const liveSectionId = await page
    .locator(".session-song .song-section[aria-current='true']")
    .first()
    .getAttribute("id");
  const pageBeforeSwipeClick = await reader.getAttribute("data-current-page");
  await dispatchSwipe(page, "left", true);
  await expect(reader).toHaveAttribute(
    "data-current-page",
    String(Number(pageBeforeSwipeClick ?? 0) + 1),
  );
  await expect(
    page.locator(".session-song .song-section[aria-current='true']").first(),
  ).toHaveAttribute("id", liveSectionId ?? "");

  const liveEntryAtBoundary = await page
    .locator(".session-song")
    .getAttribute("data-live-entry");
  for (let index = 0; index < 100; index += 1) {
    await page.keyboard.press("PageDown");
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    if (
      (await page.locator(".session-song").getAttribute("data-live-entry")) !==
      liveEntryAtBoundary
    )
      break;
  }
  await expect
    .poll(() => page.locator(".session-song").getAttribute("data-live-entry"))
    .not.toBe(liveEntryAtBoundary);
  await expect(pageCounter).toBeVisible();
});

test("the session header sync button follows the live song after browsing", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E header sync admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(
    page,
    server,
    "Session header sync",
    server.localUrl,
    "paged-reader.setlist.musicociel",
    "Long Paged Reader",
  );
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Songs", exact: true }).click();
  await addSongToSessionPlan(page, "Swing Low");
  await closeSessionPanel(page);

  const sessionSong = page.locator(".session-song");
  const liveEntry = await sessionSong.getAttribute("data-live-entry");
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => sessionSong.getAttribute("data-viewed-entry"))
    .not.toBe(liveEntry);

  const syncButton = page.locator(".session-topbar button[aria-pressed]");
  await expect(syncButton).toHaveAttribute("aria-pressed", "false");
  await expect(syncButton).toHaveAttribute(
    "aria-label",
    "Not following — tap to follow",
  );
  await syncButton.click();
  await expect(syncButton).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => sessionSong.getAttribute("data-viewed-entry"))
    .toBe(liveEntry);

  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  await page.keyboard.press("ArrowDown");
  await expect(syncButton).toHaveAttribute("aria-pressed", "false");
  await page.goto(server.localUrl);
  const returnButton = page.getByRole("button", {
    name: /^Back to session:/u,
  });
  await expect(returnButton).toBeVisible();
  await returnButton.click();
  const followedButton = page.locator(".session-topbar button[aria-pressed]");
  await expect(followedButton).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => {
      const viewed = await sessionSong.getAttribute("data-viewed-entry");
      const live = await sessionSong.getAttribute("data-live-entry");
      return viewed === live;
    })
    .toBe(true);
});

test("a setSong and setSlide grant remains usable immediately after swipes", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E setSong slide tap admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  const room = await startSession(
    page,
    server,
    "SetSong slide tap leader",
    server.localUrl,
    "paged-reader.setlist.musicociel",
    "Long Paged Reader",
  );
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Songs", exact: true }).click();
  await addSongToSessionPlan(page, "Swing Low");
  await page.getByRole("tab", { name: "Share", exact: true }).click();
  const songAndSlideLink = await createAccessLink(page, {
    label: "E2E song and slide control",
    rights: ["setSong", "setSlide"],
  });
  expect(songAndSlideLink.grants).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        scope: `session:${room}`,
        rights: expect.arrayContaining(["setSong"]),
      }),
    ]),
  );
  const followerContext = await browser.newContext({
    serviceWorkers: "allow",
    viewport: desktopViewport,
    hasTouch: true,
  });
  contexts.push(followerContext);
  const follower = await joinSession(
    followerContext,
    server,
    songAndSlideLink.secret,
    "SetSong slide tap follower",
    { baseUrl: `http://musicociel-test.localhost:${server.port}` },
  );
  const effectiveRights = await follower.evaluate(async (roomId) => {
    const response = await fetch("/api/sessions", { cache: "no-store" });
    const sessions = (await response.json()) as Array<{
      id: string;
      rights: string[];
    }>;
    return sessions.find(({ id }) => id === roomId)?.rights ?? [];
  }, room);
  expect(effectiveRights).toEqual(
    expect.arrayContaining(["setSong", "setSlide"]),
  );
  const liveEntry = await follower
    .locator(".session-song")
    .getAttribute("data-live-entry");
  const reader = follower.locator(".session-song .paged-view");
  await expect
    .poll(async () => Number(await reader.getAttribute("data-page-count")))
    .toBeGreaterThan(1);
  const horizontalCandidate = reader
    .locator(
      '.song-section[role="button"][data-page-index="1"]:not([aria-current="true"])',
    )
    .first();
  const horizontalTargetId = await horizontalCandidate.getAttribute("id");
  if (!horizontalTargetId)
    throw new Error("Horizontal swipe page has no selectable section");
  const horizontalTarget = reader.locator(`[id="${horizontalTargetId}"]`);
  const touchTap = await dispatchSwipeThenTouchTap(
    follower,
    "left",
    horizontalTargetId,
  );
  expect(touchTap.clickPrevented).toBe(false);
  expect(touchTap.reachedSection).toBe(true);
  await expect(reader).toHaveAttribute("data-current-page", "1");
  await expect(horizontalTarget).toBeVisible();
  await expect(horizontalTarget).toHaveAttribute("aria-current", "true", {
    timeout: 1000,
  });

  const mouseCandidate = reader
    .locator(
      '.song-section[role="button"][data-page-index="1"]:not([aria-current="true"])',
    )
    .first();
  const mouseTargetId = await mouseCandidate.getAttribute("id");
  if (!mouseTargetId)
    throw new Error("Mouse drag page has no selectable section");
  const mouseTarget = reader.locator(`[id="${mouseTargetId}"]`);
  const mouseDragBounds = await horizontalTarget
    .locator(".song-grid, .song-line")
    .first()
    .boundingBox();
  if (!mouseDragBounds)
    throw new Error("Mouse drag source has no measurable bounds");
  const dragStartX = mouseDragBounds.x + 4;
  const dragEndX = dragStartX + Math.min(40, mouseDragBounds.width - 8);
  const dragY = mouseDragBounds.y + mouseDragBounds.height / 2;
  await follower.mouse.move(dragStartX, dragY);
  await follower.mouse.down();
  await follower.mouse.move(dragEndX, dragY, { steps: 4 });
  await follower.mouse.up();
  await follower.evaluate(() => window.getSelection()?.removeAllRanges());
  await expect(reader).toHaveAttribute("data-current-page", "1");
  await mouseTarget.locator(".song-grid, .song-line").first().click();
  await expect(mouseTarget).toHaveAttribute("aria-current", "true", {
    timeout: 1000,
  });

  await dispatchSwipe(follower, "up");
  await expect
    .poll(() =>
      follower.locator(".session-song").getAttribute("data-viewed-entry"),
    )
    .not.toBe(liveEntry);
  await expect(follower.locator(".session-song")).toHaveAttribute(
    "data-live-entry",
    liveEntry ?? "",
  );
  const viewedEntry = await follower
    .locator(".session-song")
    .getAttribute("data-viewed-entry");
  const section = follower
    .locator(
      '.session-song .song-section[role="button"]:not([aria-current="true"])',
    )
    .first();
  const verticalTargetId = await section.getAttribute("id");
  if (!verticalTargetId)
    throw new Error("Vertical swipe song has no selectable section");
  const verticalTarget = follower.locator(`[id="${verticalTargetId}"]`);
  await expect(verticalTarget).toBeVisible();
  await verticalTarget.locator(".song-grid, .song-line").first().tap();
  await expect
    .poll(() =>
      follower.locator(".session-song").getAttribute("data-live-entry"),
    )
    .toBe(viewedEntry);
  await expect(verticalTarget).toHaveAttribute("aria-current", "true");
  await expect(
    follower.getByRole("button", { name: "Following", exact: true }),
  ).toBeVisible();
  await Promise.all(contexts.map((context) => context.close()));
  await expect(page).toHaveURL(new RegExp(`/session/${room}$`, "u"));
});

test("plan row popovers remain hittable on live and last rows", async ({
  page,
  server,
}) => {
  await page.setViewportSize(phoneViewport);
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E plan popover admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Plan popover");
  await openSessionPanel(page);
  const panel = page.getByRole("dialog", { name: "Session" });
  const liveRow = panel.locator('.plan-row[data-live="true"]');
  const lastRow = panel.locator(".plan-row").last();

  for (const row of [liveRow, lastRow]) {
    const trigger = row.getByRole("button", { name: "Actions" });
    await trigger.click();
    const menu = page.locator("[popover]:popover-open");
    await expect(menu).toBeVisible();
    const triggerBounds = await trigger.boundingBox();
    const menuBounds = await menu.boundingBox();
    expect(triggerBounds).not.toBeNull();
    expect(menuBounds).not.toBeNull();
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    if (triggerBounds && menuBounds && viewport) {
      expect(menuBounds.x).toBeGreaterThanOrEqual(0);
      expect(menuBounds.y).toBeGreaterThanOrEqual(0);
      expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(
        viewport.width,
      );
      expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(
        viewport.height,
      );
      const opensAbove =
        menuBounds.y + menuBounds.height <= triggerBounds.y + 1;
      const opensBelow =
        menuBounds.y >= triggerBounds.y + triggerBounds.height - 1;
      expect(opensAbove || opensBelow).toBe(true);
    }

    const items = menu.getByRole("button");
    const count = await items.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const item = items.nth(index);
      await expect(item).toBeVisible();
      const bounds = await item.boundingBox();
      expect(bounds).not.toBeNull();
      if (!bounds) continue;
      const label = await item.getAttribute("aria-label");
      const hit = await page.evaluate(
        ({ x, y }) =>
          document
            .elementFromPoint(x, y)
            ?.closest("button")
            ?.getAttribute("aria-label"),
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      );
      expect(hit).toBe(label);
    }
    await trigger.click();
  }
});

test("session plan rows save key and capo", async ({ page, server }) => {
  await page.setViewportSize(phoneViewport);
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E key capo admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Key and capo");
  await openSessionPanel(page);

  const row = page
    .getByRole("dialog", { name: "Session" })
    .locator(".plan-row")
    .first();
  const openEditor = async () => {
    await row.getByRole("button", { name: "Actions" }).click();
    await page
      .locator("#plan-actions-0")
      .getByRole("button", { name: "Key & capo…" })
      .click();
    return page.getByRole("dialog", { name: "Key & capo" });
  };

  const editor = await openEditor();
  const key = editor.getByRole("combobox", { name: "Key", exact: true });
  await key.selectOption({ label: "A (+2)" });
  const capoPlus = editor.getByRole("button", { name: "Capo +1" });
  for (let step = 0; step < 3; step += 1) await capoPlus.click();
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog", { name: "Key & capo…" })).toHaveCount(
    0,
  );

  const reopenedEditor = await openEditor();
  await expect(
    reopenedEditor.getByRole("combobox", { name: "Key", exact: true }),
  ).toHaveValue("2");
  await expect(
    reopenedEditor.locator('[data-control-value="capo"]'),
  ).toHaveText("3");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Key & capo" })).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "Session", exact: true }),
  ).toBeVisible();
});

test("reset session display key and capo survive song browsing", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E session display reset",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Session display reset");
  await openSessionPanel(page);

  const row = page
    .getByRole("dialog", { name: "Session", exact: true })
    .locator(".plan-row")
    .first();
  await row.getByRole("button", { name: "Key & capo…" }).click();
  const planDialog = page.getByRole("dialog", { name: "Key & capo" });
  await planDialog
    .getByRole("combobox", { name: "Key", exact: true })
    .selectOption({ label: "A (+2)" });
  await planDialog.getByRole("button", { name: "Save" }).click();
  await expect(planDialog).toHaveCount(0);
  await closeSessionPanel(page);

  await page
    .locator(".session-topbar")
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  const key = page.getByRole("combobox", { name: "Key", exact: true });
  const capo = page.locator('[data-control-value="capo"]');
  await expect(key).toHaveValue("0");
  await key.selectOption("2");
  await page
    .getByRole("button", { name: "Reset to session key", exact: true })
    .click();
  await expect(key).toHaveValue("0");
  await expect(page.locator('[data-control-value="capo"]')).toHaveText("0");
  await page.getByRole("button", { name: "Capo +1" }).click();
  await expect(capo).toHaveText("1");
  await page
    .getByRole("button", { name: "Reset to session capo", exact: true })
    .click();
  await expect(capo).toHaveText("0");
  await page
    .locator(".session-topbar")
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Next song", exact: true }).click();
  await expect(page.locator(".session-topbar h1")).toContainText(
    "Be Thou My Vision",
  );
  await page
    .locator(".session-topbar")
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Key +1", exact: true }).click();
  await expect(key).toHaveValue("1");
  await page
    .locator(".session-topbar")
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Previous song", exact: true })
    .click();
  await expect(page.locator(".session-topbar h1")).toContainText(
    "Amazing Grace",
  );
  await page
    .locator(".session-topbar")
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await expect(key).toHaveValue("0");
  await expect(key.locator("option:checked")).toHaveText("A (original)");
  await expect(capo).toHaveText("0");
});

test("Escape closes the access-link dialog without closing the session panel", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E nested dialog escape admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Nested dialog Escape");
  await openSessionPanel(page);

  const panel = page.getByRole("dialog", { name: "Session", exact: true });
  await panel.getByRole("tab", { name: "Share", exact: true }).click();
  await panel.getByRole("button", { name: "Create access link" }).click();
  const createLinkDialog = page.getByRole("dialog", {
    name: "Create access link",
    exact: true,
  });
  await expect(createLinkDialog).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(createLinkDialog).toHaveCount(0);
  await expect(panel).toBeVisible();

  await page.setViewportSize({ width: 320, height: 640 });
  await panel.getByRole("tab", { name: "Songs", exact: true }).click();
  const planActions = page
    .locator(".plan-row")
    .first()
    .getByRole("button", { name: "Actions", exact: true });
  const planMenu = page.locator("#plan-actions-0");
  await planActions.click();
  await expect(planMenu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(planMenu).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(planActions).toBeFocused();
});

test("session people controls keep their positions while rights load", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E stable people controls",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  const roomId = await startSession(page, server, "Stable people controls");

  let releaseLoad = () => {};
  let markLoadStarted = () => {};
  let markLoadContinued = () => {};
  let heldLoad = false;
  const loadGate = new Promise<void>((resolve) => (releaseLoad = resolve));
  const loadStarted = new Promise<void>(
    (resolve) => (markLoadStarted = resolve),
  );
  const loadContinued = new Promise<void>(
    (resolve) => (markLoadContinued = resolve),
  );
  await page.route("**/api/auth/grants?*", async (route) => {
    const scope = new URL(route.request().url()).searchParams.get("scope");
    if (scope !== `session:${roomId}` || heldLoad) {
      await route.continue();
      return;
    }
    heldLoad = true;
    markLoadStarted();
    await loadGate;
    await route.continue();
    markLoadContinued();
  });

  try {
    await openSessionPanel(page);
    const panel = page.getByRole("dialog", { name: "Session", exact: true });
    const peopleTab = panel.getByRole("tab", {
      name: "People",
      exact: true,
    });
    const beforeTab = await peopleTab.boundingBox();
    expect(beforeTab).not.toBeNull();
    await peopleTab.click();
    await loadStarted;

    const duringTab = await peopleTab.boundingBox();
    expect(duringTab).not.toBeNull();
    expect(duringTab!.x).toBeCloseTo(beforeTab!.x, 1);
    expect(duringTab!.y).toBeCloseTo(beforeTab!.y, 1);
    expect(duringTab!.width).toBeCloseTo(beforeTab!.width, 1);
    expect(duringTab!.height).toBeCloseTo(beforeTab!.height, 1);

    const people = panel.locator("#session-people-tab");
    const rightsControl = people.getByLabel("Manage session access", {
      exact: true,
    });
    await expect(rightsControl).toBeVisible();
    await expect(people.getByRole("status")).toBeVisible();
    const during = await rightsControl.boundingBox();
    expect(during).not.toBeNull();

    releaseLoad();
    await expect(people.getByRole("status")).toHaveCount(0);
    await expect(peopleTab).toBeEnabled();
    await expect(rightsControl).toBeDisabled();
    const after = await rightsControl.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.x).toBeCloseTo(during!.x, 1);
    expect(after!.y).toBeCloseTo(during!.y, 1);
    expect(after!.width).toBeCloseTo(during!.width, 1);
    expect(after!.height).toBeCloseTo(during!.height, 1);

    const afterTab = await peopleTab.boundingBox();
    expect(afterTab).not.toBeNull();
    expect(afterTab!.x).toBeCloseTo(beforeTab!.x, 1);
    expect(afterTab!.y).toBeCloseTo(beforeTab!.y, 1);
    expect(afterTab!.width).toBeCloseTo(beforeTab!.width, 1);
    expect(afterTab!.height).toBeCloseTo(beforeTab!.height, 1);
  } finally {
    releaseLoad();
    if (heldLoad) await loadContinued;
    await page.unroute("**/api/auth/grants?*");
  }
});

test("minor key options preserve an unset capo override", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E minor key capo admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  const roomId = await startSession(page, server, "Minor key and capo");
  await openSessionPanel(page);
  await page.getByRole("button", { name: "Add song" }).click();

  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Minor Key Capo");
  const result = search.locator("li").filter({ hasText: "Minor Key Capo" });
  await expect(result).toBeVisible();
  await result.getByRole("button", { name: "Add and make current" }).click();

  const row = page.locator(".plan-row").filter({ hasText: "Minor Key Capo" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Key & capo…" }).click();
  const editor = page.getByRole("dialog", { name: "Key & capo" });
  const key = editor.getByRole("combobox", { name: "Key", exact: true });
  const capo = editor.locator('[data-control-value="capo"]');
  await expect(capo).toHaveText("2");
  await expect(key.locator("option")).toHaveText([
    "Em (−5)",
    "Fm (−4)",
    "F#m (−3)",
    "Gm (−2)",
    "Abm (−1)",
    "Am (original)",
    "Bbm (+1)",
    "Bm (+2)",
    "Cm (+3)",
    "C#m (+4)",
    "Dm (+5)",
    "Ebm (+6)",
  ]);
  const save = editor.getByRole("button", { name: "Save", exact: true });
  await editor.getByRole("button", { name: "Capo +1" }).click();
  await expect(capo).toHaveText("3");
  await editor.getByRole("button", { name: "Reset to song capo" }).click();
  await expect(capo).toHaveText("2");
  await key.selectOption({ label: "Bbm (+1)" });
  await editor.getByRole("button", { name: "Reset to song key" }).click();
  await expect(key).toHaveValue("0");
  await key.selectOption({ label: "Bbm (+1)" });
  await save.click();
  await expect(page.getByText("Capo 2", { exact: true })).toBeVisible();

  const savedEntry = await page.evaluate((room) => {
    const stored = localStorage.getItem(`musicociel.session.${room}`);
    const snapshot = stored ? JSON.parse(stored) : undefined;
    return snapshot?.plan?.find(
      (entry: { path?: string }) => entry.path === "minor-key-capo.cho",
    );
  }, roomId);
  expect(savedEntry).toMatchObject({ key: "Bbm" });
  expect(savedEntry).not.toHaveProperty("capo");
});

test("global search finds lyric words and adds a song to the session plan", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E global search admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Global search");
  await openSessionPanel(page);
  await page.getByRole("button", { name: "Add song" }).click();

  const search = page.getByRole("dialog", { name: "Search" });
  const input = search.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await input.fill("wretch");
  const result = search.locator("li").filter({ hasText: "Amazing Grace" });
  await expect(result).toBeVisible();
  await page.context().setOffline(true);
  await expect(page.locator(".session-topbar")).toHaveAttribute(
    "data-connected",
    "false",
  );
  const makeCurrent = result.getByRole("button", {
    name: "Make current",
    exact: true,
  });
  await expect(makeCurrent).toBeDisabled();
  await expect(
    result.getByRole("button", { name: "Add and make current" }),
  ).toHaveCount(0);
  await expect(makeCurrent).toHaveAttribute(
    "title",
    "Reconnect before making current",
  );
  await expect(
    result.getByRole("button", { name: "Add to plan" }),
  ).toBeEnabled();
  await page.context().setOffline(false);
  await expect(page.locator(".session-topbar")).toHaveAttribute(
    "data-connected",
    "true",
    { timeout: 15_000 },
  );
  const count = await page.locator(".plan-row").count();
  await result.getByRole("button", { name: "Add to plan" }).click();
  await expect(page.getByRole("dialog", { name: "Search" })).toHaveCount(0);
  await expect(page.locator(".plan-row")).toHaveCount(count + 1);

  await page.getByRole("button", { name: "Add song" }).click();
  const reopenedSearch = page.getByRole("dialog", { name: "Search" });
  await expect(
    reopenedSearch.getByRole("searchbox", { name: /Search songs/u }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(reopenedSearch).toHaveCount(0);
  await expect(page.locator("#session-panel")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add song" })).toBeFocused();
});

test("global search does not send slide shortcuts to the session", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E search shortcut admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Search shortcut");
  const activeSection = page.locator(
    ".session-song .song-section[aria-current='true']",
  );
  await expect(activeSection).toBeVisible();
  const initialSectionId = await activeSection.getAttribute("id");

  await openSessionPanel(page);
  await page.getByRole("button", { name: "Add song" }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  const input = search.getByRole("searchbox", { name: /Search songs/u });
  await input.fill("Be Thou My Vision");
  await expect(
    search.locator("li").filter({ hasText: "Be Thou My Vision" }),
  ).toBeVisible();
  await search
    .locator(".overflow-y-auto")
    .evaluate((element) => element.dispatchEvent(new Event("scroll")));
  await expect(input).not.toBeFocused();

  await page.keyboard.press("PageDown");
  await expect(
    page.locator(".session-song .song-section[aria-current='true']"),
  ).toHaveAttribute("id", initialSectionId!);
  await search
    .locator("li")
    .filter({ hasText: "Be Thou My Vision" })
    .getByRole("link")
    .click();
  await expect(page).toHaveURL(/\/be-thou-my-vision\.cho$/u);
  await page.getByRole("button", { name: /^Back to session:/u }).click();
  await expect(
    page.getByRole("button", {
      name: "Following",
      exact: true,
    }),
  ).toBeVisible();
});

test("the current session button returns to the room and clears when it ends", async ({
  page,
  server,
}) => {
  const room = await startSession(page, server, "Current session return");
  await page.goto(server.localUrl);
  const returnButton = page.getByRole("button", {
    name: /^Back to session:/u,
  });
  await expect(returnButton).toBeVisible();
  await returnButton.click();
  await expect(page).toHaveURL(`${server.localUrl}/session/${room}?follow=1`);

  await openSessionPanel(page);
  const panel = page.getByRole("dialog", { name: "Session", exact: true });
  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await panel.getByRole("button", { name: "End session" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("musicociel.currentSession")),
    )
    .toBeNull();

  await page.goto(server.localUrl);
  await expect(
    page.getByRole("button", { name: /^Back to session:/u }),
  ).toHaveCount(0);
});

async function dispatchSwipe(
  page: Page,
  direction: "up" | "down" | "left" | "right",
  dispatchSectionClick = false,
) {
  await page
    .locator(".session-song .paged-view")
    .first()
    .evaluate(
      (element, options) => {
        const root = element as HTMLElement;
        const originalSetPointerCapture = root.setPointerCapture;
        root.setPointerCapture = () => {};
        const bounds = root.getBoundingClientRect();
        const startX = bounds.left + bounds.width / 2;
        const startY = bounds.top + bounds.height / 2;
        const distance = 100;
        const endX =
          startX +
          (options.direction === "left"
            ? -distance
            : options.direction === "right"
              ? distance
              : 0);
        const endY =
          startY +
          (options.direction === "up"
            ? -distance
            : options.direction === "down"
              ? distance
              : 0);
        const dispatchPointer = (
          type: "pointerdown" | "pointermove" | "pointerup",
          clientX: number,
          clientY: number,
        ) => {
          root.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 55,
              pointerType: "touch",
              isPrimary: true,
              clientX,
              clientY,
            }),
          );
        };
        dispatchPointer("pointerdown", startX, startY);
        dispatchPointer("pointermove", endX, endY);
        dispatchPointer("pointerup", endX, endY);
        if (options.dispatchSectionClick) {
          const section = root.querySelector<HTMLElement>(
            ".song-section[role='button']",
          );
          section?.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true }),
          );
        }

        root.setPointerCapture = originalSetPointerCapture;
      },
      { direction, dispatchSectionClick },
    );
}

async function dispatchSwipeThenTouchTap(
  page: Page,
  direction: "left" | "right",
  targetId: string,
) {
  const swipeStartedAt = Date.now();
  const tapResult = await page
    .locator(".session-song .paged-view")
    .first()
    .evaluate(
      async (element, options) => {
        const root = element as HTMLElement;
        const originalSetPointerCapture = root.setPointerCapture;
        root.setPointerCapture = () => {};
        const bounds = root.getBoundingClientRect();
        const startX = bounds.left + bounds.width / 2;
        const startY = bounds.top + bounds.height / 2;
        const endX = startX + (options.direction === "left" ? -100 : 100);
        const dispatchPointer = (
          target: HTMLElement,
          type: "pointerdown" | "pointermove" | "pointerup",
          pointerId: number,
          clientX: number,
          clientY: number,
        ) => {
          target.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId,
              pointerType: "touch",
              isPrimary: true,
              button: 0,
              clientX,
              clientY,
            }),
          );
        };
        const startedAt = performance.now();
        dispatchPointer(root, "pointerdown", 55, startX, startY);
        dispatchPointer(root, "pointermove", 55, endX, startY);
        dispatchPointer(root, "pointerup", 55, endX, startY);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 190));
        const section = document.getElementById(options.targetId);
        if (!section || section.inert)
          throw new Error("Swipe tap target is not ready");
        if (performance.now() - startedAt >= 250)
          throw new Error("Swipe tap was not dispatched within 250ms");
        const tapBounds = section.getBoundingClientRect();
        const tapX = tapBounds.left + tapBounds.width / 2;
        const tapY = tapBounds.top + tapBounds.height / 2;
        let reachedSection = false;
        section.addEventListener(
          "click",
          () => {
            reachedSection = true;
          },
          { once: true },
        );
        dispatchPointer(section, "pointerdown", 56, tapX, tapY);
        dispatchPointer(section, "pointerup", 56, tapX, tapY);
        const clickEvent = new PointerEvent("click", {
          bubbles: true,
          cancelable: true,
          pointerId: 56,
          pointerType: "touch",
          isPrimary: true,
          button: 0,
          clientX: tapX,
          clientY: tapY,
        });
        section.dispatchEvent(clickEvent);
        root.setPointerCapture = originalSetPointerCapture;
        return {
          clickPrevented: clickEvent.defaultPrevented,
          reachedSection,
        };
      },
      { direction, targetId },
    );
  if (Date.now() - swipeStartedAt >= 250)
    throw new Error("Swipe tap was not dispatched within 250ms");
  return tapResult;
}
