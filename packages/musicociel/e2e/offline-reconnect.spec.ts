import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  closeSessionPanel,
  createAccessLink,
  desktopViewport,
  joinSession,
  openAccessLinks,
  openSessionPanel,
  redeemServerLink,
  startSession,
  waitForConnection,
  waitForServiceWorkerControl,
} from "./helpers.js";

test("cached sessions reopen offline and reconnect after a server restart", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E offline reconnect admin",
    rights: ["admin", "edit", "createSessions"],
  });
  const sessionContext = await browser.newContext({
    serviceWorkers: "allow",
    viewport: desktopViewport,
  });
  contexts.push(sessionContext);

  try {
    const sessionPage = await sessionContext.newPage();
    await redeemServerLink(sessionPage, server, adminLink.secret);
    await startSession(sessionPage, server, "Offline leader", server.localUrl);
    await waitForServiceWorkerControl(sessionPage);

    await sessionContext.setOffline(true);
    await sessionPage.reload();
    await expect(
      sessionPage.locator(".session-song .song-line").first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      sessionPage.locator(".session-song .song-line").first(),
    ).toContainText(/\S/u);
    await sessionContext.setOffline(false);
    await waitForConnection(sessionPage, true);

    const setlistContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 390, height: 844 },
    });
    contexts.push(setlistContext);
    const setlistPage = await setlistContext.newPage();
    await setlistPage.goto(
      `${server.localUrl}/lib/e2e/setlist/e2e.setlist.musicociel`,
    );
    await expect(
      setlistPage.getByRole("heading", { name: "E2E setlist" }),
    ).toBeVisible();
    await expect(setlistPage.getByText("Amazing Grace").first()).toBeVisible();
    await waitForServiceWorkerControl(setlistPage);
    await setlistContext.setOffline(true);
    await setlistPage.reload();
    await expect(
      setlistPage.getByRole("heading", { name: "E2E setlist" }),
    ).toBeVisible();
    await expect(setlistPage.getByText("Amazing Grace").first()).toBeVisible();
    await expect(
      setlistPage.getByRole("button", { name: "Save", exact: true }),
    ).toHaveCount(0);
    await setlistContext.setOffline(false);

    await server.stop();
    await waitForConnection(sessionPage, false);
    const liveEntryDuringOutage = await sessionPage
      .locator(".session-song")
      .getAttribute("data-live-entry");
    await sessionPage.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await sessionPage.keyboard.press("ArrowDown");
    await expect(sessionPage.locator(".session-song")).toHaveAttribute(
      "data-live-entry",
      liveEntryDuringOutage ?? "",
    );
    await server.start();
    await waitForConnection(sessionPage, true);
    await expect(
      sessionPage.locator(".session-song .song-line").first(),
    ).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("offline plan conflicts adopt the server plan after reconnect", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E plan conflict admin",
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
    await startSession(leader, server, "Plan leader");
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const coLeaderLink = await createAccessLink(leader, {
      label: "E2E plan co-leader",
      preset: "custom",
      rights: ["view", "setSong", "setSlide", "editPlan", "admin"],
    });
    const coLeaderContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(coLeaderContext);
    const coLeader = await joinSession(
      coLeaderContext,
      server,
      coLeaderLink.secret,
      "Plan co-leader",
      { baseUrl: server.localUrl },
    );
    await waitForServiceWorkerControl(coLeader);
    await openSessionPanel(coLeader);
    await coLeader.getByRole("tab", { name: "Songs", exact: true }).click();
    const rows = coLeader.locator(".plan-row");
    const initialCount = await rows.count();
    const movedRow = rows.last();
    const movedTitle = (
      await movedRow.locator("button span").first().innerText()
    ).trim();
    await coLeaderContext.setOffline(true);
    await waitForConnection(coLeader, false);
    await movedRow.getByRole("button", { name: "Move up" }).click();
    await expect(
      rows
        .nth(initialCount - 2)
        .locator("button span")
        .first(),
    ).toContainText(movedTitle);

    await coLeader.reload();
    await expect(
      coLeader.locator(".session-song .song-line").first(),
    ).toBeVisible();
    await openSessionPanel(coLeader);
    await coLeader.getByRole("tab", { name: "Songs", exact: true }).click();
    await expect(
      coLeader
        .locator(".plan-row")
        .nth(initialCount - 2)
        .locator("button span")
        .first(),
    ).toContainText(movedTitle);

    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Songs", exact: true }).click();
    await leader
      .locator(".plan-row")
      .filter({ hasText: movedTitle })
      .last()
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(leader.locator(".plan-row")).toHaveCount(initialCount - 1);

    await coLeaderContext.setOffline(false);
    await waitForConnection(coLeader, true);
    await closeSessionPanel(coLeader);
    await expect(
      coLeader.getByRole("alert").filter({
        hasText:
          "The plan changed while you were offline; your edit was discarded.",
      }),
    ).toBeVisible({ timeout: 30_000 });
    await openSessionPanel(coLeader);
    await coLeader.getByRole("tab", { name: "Songs", exact: true }).click();
    await expect(coLeader.locator(".plan-row")).toHaveCount(initialCount - 1);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
