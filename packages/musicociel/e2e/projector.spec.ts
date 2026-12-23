import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  createAccessLink,
  closeSessionPanel,
  desktopViewport,
  joinSession,
  openAccessLinks,
  openSessionPanel,
  redeemServerLink,
  startSession,
} from "./helpers.js";

test("projector fits, captions comment-only sections, and exits cleanly", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E projector admin",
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
    await startSession(leader, server, "Projector leader");
    const roomId = new URL(leader.url()).pathname.split("/").at(-1);
    if (!roomId) throw new Error("Session route has no room id");
    const projector = await leaderContext.newPage();
    await projector.goto(
      `${server.url}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(projector.locator(".projector-screen")).toBeVisible();
    await expect(
      projector.locator(
        '.projector-screen [role="status"][aria-label="Connected"]',
      ),
    ).toBeVisible({ timeout: 15_000 });

    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();
    await expect
      .poll(() =>
        projector.locator(".projector-screen").evaluate((screen) => {
          const bounds = screen.getBoundingClientRect();
          return (
            bounds.width <= window.innerWidth + 1 &&
            bounds.height <= window.innerHeight + 1 &&
            screen.scrollWidth <= screen.clientWidth + 1 &&
            screen.scrollHeight <= screen.clientHeight + 1
          );
        }),
      )
      .toBe(true);

    const commentSection = leader.locator(".session-song .song-section").last();
    await commentSection.click();
    await expect(
      projector.locator(".projector-screen .projector-comment"),
    ).toHaveText("Hold for the response");
    await leader.close({ runBeforeUnload: true });
    await expect(
      projector.getByText(
        "Projector disconnected — reopen it from the session",
        { exact: true },
      ),
    ).toBeVisible();

    const exit = projector.getByRole("button", { name: "Exit projector" });
    await expect(exit).toHaveCount(0);
    await projector.mouse.move(12, 12);
    await expect(exit).toBeVisible();
    await expect(exit).toHaveCount(0, { timeout: 5_000 });
    const homeNavigation = projector.waitForURL((url) => url.pathname === "/", {
      timeout: 15_000,
    });
    await projector.keyboard.press("Escape");
    await homeNavigation;
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector scrolls oversized sections to their last line", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E long projector admin",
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
      "Long projector leader",
      server.url,
      "long-projector.setlist.musicociel",
      "Long projector line 01",
    );
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const projectorLink = await createAccessLink(leader, {
      label: "E2E long projector follow",
      preset: "follow",
    });
    const projectorContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 1280, height: 720 },
    });
    contexts.push(projectorContext);
    const projector = await joinSession(
      projectorContext,
      server,
      projectorLink.secret,
      "E2E long projector",
      { display: true },
    );

    await closeSessionPanel(leader);
    const reader = projector.locator(".projector-screen .reader");
    const lastLine = projector.locator(".projector-screen .song-line").last();
    await expect(lastLine).toHaveText("Long projector final line");
    await expect(reader).toHaveClass(/projector-overflow/);
    await reader.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() =>
        lastLine.evaluate((line) => {
          const lineBounds = line.getBoundingClientRect();
          const readerBounds = line.closest(".reader")?.getBoundingClientRect();
          return Boolean(
            readerBounds &&
            lineBounds.top >= readerBounds.top - 1 &&
            lineBounds.bottom <= readerBounds.bottom + 1,
          );
        }),
      )
      .toBe(true);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
