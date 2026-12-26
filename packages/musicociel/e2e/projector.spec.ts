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
  revokeAccessLink,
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
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const slidesLink = await createAccessLink(leader, {
      label: "E2E projector slide control",
      preset: "slides",
    });
    await closeSessionPanel(leader);
    const projector = await leaderContext.newPage();
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(projector.locator(".projector-screen")).toBeVisible();
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );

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

    await leader.close({ runBeforeUnload: true });
    const slideContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(slideContext);
    const slideController = await joinSession(
      slideContext,
      server,
      slidesLink.secret,
      "Projector slide controller",
    );
    const commentSection = slideController
      .locator(".session-song .song-section[role='button']")
      .last();
    await commentSection.click();
    await expect(
      projector.locator(".projector-screen .projector-comment"),
    ).toHaveText("Hold for the response");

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

test("projector omits chord-only lines when chords are hidden", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E chord-only projector admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  const roomId = await startSession(
    page,
    server,
    "Chord-only projector",
    server.localUrl,
    "paged-reader.setlist.musicociel",
    "Long Paged Reader",
  );
  const projector = await page.context().newPage();
  await projector.goto(
    `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
  );
  await expect(projector.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "true",
    { timeout: 15_000 },
  );
  const firstLine = projector.locator(".projector-screen .song-line").first();
  await expect(firstLine).toContainText("Hello world");
  await expect(
    projector.locator(".projector-screen .song-line.chords-only"),
  ).toHaveCount(0);
  await projector.close();
});

test("projector retries device startup after coming online", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E offline projector admin",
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
    const roomId = await startSession(leader, server, "Offline projector");
    const projector = await leaderContext.newPage();
    let failBootstrap = true;
    await projector.route("**/api/auth/device", async (route) => {
      if (failBootstrap) {
        failBootstrap = false;
        await projector.context().setOffline(true);
        await route.abort();
      } else {
        await route.continue();
      }
    });
    const bootstrapRequest = projector.waitForRequest("**/api/auth/device");
    const startupFailure = projector.waitForEvent("console", (message) =>
      message.text().includes("Could not connect projector"),
    );
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await Promise.all([bootstrapRequest, startupFailure]);
    await projector.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "false",
    );

    await projector.context().setOffline(false);
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector retries startup after the server becomes available", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E projector startup retry",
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
    const roomId = await startSession(
      leader,
      server,
      "Projector startup retry",
    );
    const projector = await leaderContext.newPage();
    let blockDeviceRequests = true;
    let failedRequests = 0;
    await projector.route("**/api/auth/device", async (route) => {
      if (blockDeviceRequests) {
        failedRequests += 1;
        await route.abort();
      } else {
        await route.continue();
      }
    });
    const bootstrapRequest = projector.waitForRequest("**/api/auth/device");
    const startupFailure = projector.waitForEvent("console", (message) =>
      message.text().includes("Could not connect projector"),
    );
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await Promise.all([bootstrapRequest, startupFailure]);
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "false",
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();
    await expect.poll(() => failedRequests).toBeGreaterThanOrEqual(2);

    blockDeviceRequests = false;
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector displays cached session content before joining while offline", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E cached offline projector admin",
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
    const roomId = await startSession(
      leader,
      server,
      "Cached offline projector",
    );
    const projector = await leaderContext.newPage();

    await leaderContext.setOffline(true);
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "false",
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();

    await leaderContext.setOffline(false);
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector follows local slide changes while disconnected", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E offline slide projector admin",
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
    const roomId = await startSession(leader, server, "Offline slide leader");
    const projector = await leaderContext.newPage();
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );

    const projectorLine = projector
      .locator(".projector-screen .song-line")
      .first();
    await expect(projectorLine).toContainText("Amazing grace");

    await leaderContext.setOffline(true);
    await expect(leader.locator(".session-topbar")).toHaveAttribute(
      "data-connected",
      "false",
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "false",
    );
    await leader.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await leader.keyboard.press("PageDown");
    await expect(projectorLine).toContainText(/Twas grace/u);
    await expect(projectorLine).not.toContainText("Amazing grace");
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector preserves the live slide when the line limit is removed", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E projector reflow admin",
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
    const roomId = await startSession(
      leader,
      server,
      "Projector reflow leader",
      server.localUrl,
      "long-projector.setlist.musicociel",
      /Long Projector/i,
    );
    const projector = await leaderContext.newPage();
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );

    const projectorLines = projector.locator(".projector-screen .song-line");
    const firstLine = projectorLines.first();
    await expect(firstLine).toHaveText("Long projector line 01");
    for (let slide = 2; slide <= 7; slide += 1) {
      await leader.keyboard.press("PageDown");
      const startingLine = String((slide - 1) * 5 + 1).padStart(2, "0");
      await expect(firstLine).toHaveText(`Long projector line ${startingLine}`);
    }

    await leader.getByRole("button", { name: "Settings", exact: true }).click();
    const lineLimit = leader.getByRole("group", { name: "Lines per slide" });
    const decreaseLimit = lineLimit.getByRole("button", {
      name: "Lines per slide −1",
      exact: true,
    });
    for (let step = 0; step < 5; step += 1) await decreaseLimit.click();
    await expect(lineLimit.locator("output")).toHaveText("Off");

    await expect(
      projectorLines.filter({ hasText: "Long projector line 31" }),
    ).toBeVisible();
    await expect(projectorLines.last()).toHaveText("Long projector final line");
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
      server.localUrl,
      "long-projector.setlist.musicociel",
      /Long Projector/i,
    );
    await leader.getByRole("button", { name: "Settings", exact: true }).click();
    const lineLimit = leader.getByRole("group", { name: "Lines per slide" });
    const decreaseLimit = lineLimit.getByRole("button", {
      name: "Lines per slide −1",
      exact: true,
    });
    for (let step = 0; step < 5; step += 1) await decreaseLimit.click();
    await expect(lineLimit.locator("output")).toHaveText("Off");
    await leader.getByRole("button", { name: "Settings", exact: true }).click();
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const projector = await leaderContext.newPage();
    await projector.setViewportSize({ width: 1280, height: 720 });
    const roomId = new URL(leader.url()).pathname.split("/").at(-1);
    if (!roomId) throw new Error("Session route has no room id");
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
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

test("projector persists the current slide for an offline reload", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E projector snapshot admin",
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
    const roomId = await startSession(leader, server, "Projector snapshot");
    const initialSnapshot = await leader.evaluate(
      (room) => localStorage.getItem(`musicociel.session.${room}`),
      roomId,
    );
    if (!initialSnapshot) throw new Error("Session snapshot is unavailable");

    const projectorContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(projectorContext);
    await projectorContext.addInitScript(
      ({ room, snapshot }: { room: string; snapshot: string }) => {
        const key = `musicociel.session.${room}`;
        if (!localStorage.getItem(key)) localStorage.setItem(key, snapshot);
      },
      { room: roomId, snapshot: initialSnapshot },
    );
    const projectorReg = await projectorContext.request.post(
      `${server.localUrl}/api/auth/device`,
      { data: { name: "Guest" } },
    );
    expect(projectorReg.status()).toBe(201);
    const projectorRedeem = await projectorContext.request.post(
      `${server.localUrl}/api/auth/links/redeem`,
      { data: { secret: adminLink.secret } },
    );
    expect(projectorRedeem.status()).toBe(200);
    const projector = await projectorContext.newPage();
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();

    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const slidesLink = await createAccessLink(leader, {
      label: "E2E projector snapshot slide control",
      preset: "slides",
    });
    await closeSessionPanel(leader);
    const slideContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(slideContext);
    const slideController = await joinSession(
      slideContext,
      server,
      slidesLink.secret,
      "Projector snapshot slide controller",
    );
    await slideController
      .locator(".session-song .song-section[role='button']")
      .last()
      .click();
    await expect(
      projector.locator(".projector-screen .projector-comment"),
    ).toHaveText("Hold for the response");
    await expect
      .poll(() =>
        projector.evaluate(
          (room) => localStorage.getItem(`musicociel.session.${room}`),
          roomId,
        ),
      )
      .not.toBe(initialSnapshot);

    await Promise.all([leader.close(), slideController.close()]);
    await projectorContext.setOffline(true);
    await projector.reload();
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "false",
    );
    await expect(
      projector.locator(".projector-screen .projector-comment"),
    ).toHaveText("Hold for the response");
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector keeps access already granted by a revoked link", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E projector revocation admin",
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
    const roomId = await startSession(leader, server, "Revoked projector");
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const followLink = await createAccessLink(leader, {
      label: "E2E revoked projector viewer",
      preset: "follow",
    });

    const viewerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(viewerContext);
    const guestBaseUrl = `http://musicociel-test.localhost:${server.port}`;
    await joinSession(
      viewerContext,
      server,
      followLink.secret,
      "Projector viewer",
      {
        baseUrl: guestBaseUrl,
      },
    );
    const projector = await viewerContext.newPage();
    await projector.goto(
      `${guestBaseUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();
    expect(
      await projector.evaluate(
        (room) => localStorage.getItem(`musicociel.session.${room}`),
        roomId,
      ),
    ).not.toBeNull();

    await revokeAccessLink(leader, "E2E revoked projector viewer");
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible({ timeout: 15_000 });
    expect(
      await projector.evaluate(
        (room) => localStorage.getItem(`musicociel.session.${room}`),
        roomId,
      ),
    ).not.toBeNull();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector clears cached session content when the session has ended", async ({
  page,
  server,
}) => {
  const roomId = `missing-projector-${Date.now()}`;
  await page.addInitScript((room) => {
    localStorage.setItem(
      `musicociel.session.${room}`,
      JSON.stringify({ plan: [{ id: "cached" }], state: { entry: "cached" } }),
    );
    localStorage.setItem(`musicociel.sessionVersion.${room}`, "1");
    localStorage.setItem(`musicociel.viewed.${room}`, "cached");
    localStorage.setItem(`musicociel.pendingPlan.${room}`, "{}");
  }, roomId);

  await page.goto(
    `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
  );
  await expect(
    page.getByRole("heading", { name: "Session ended", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".projector-screen .song-line")).toHaveCount(0);
  expect(
    await page.evaluate(
      (room) => [
        localStorage.getItem(`musicociel.session.${room}`),
        localStorage.getItem(`musicociel.sessionVersion.${room}`),
        localStorage.getItem(`musicociel.viewed.${room}`),
        localStorage.getItem(`musicociel.pendingPlan.${room}`),
      ],
      roomId,
    ),
  ).toEqual([null, null, null, null]);
});

test("projector handles the host ending a connected session", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E live-ending projector admin",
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
    const roomId = await startSession(leader, server, "Live-ending projector");
    const projectorContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(projectorContext);
    await projectorContext.addInitScript((room) => {
      localStorage.setItem(
        `musicociel.session.${room}`,
        JSON.stringify({
          plan: [{ id: "cached" }],
          state: { entry: "cached" },
        }),
      );
      localStorage.setItem(`musicociel.sessionVersion.${room}`, "1");
      localStorage.setItem(`musicociel.viewed.${room}`, "cached");
      localStorage.setItem(`musicociel.pendingPlan.${room}`, "{}");
    }, roomId);
    const projectorReg = await projectorContext.request.post(
      `${server.localUrl}/api/auth/device`,
      { data: { name: "Guest" } },
    );
    expect(projectorReg.status()).toBe(201);
    const projectorRedeem = await projectorContext.request.post(
      `${server.localUrl}/api/auth/links/redeem`,
      { data: { secret: adminLink.secret } },
    );
    expect(projectorRedeem.status()).toBe(200);
    const projector = await projectorContext.newPage();
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 15_000 },
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible();
    expect(
      await projector.evaluate(
        (room) => localStorage.getItem(`musicociel.session.${room}`),
        roomId,
      ),
    ).not.toBeNull();

    await openSessionPanel(leader);
    leader.once("dialog", (dialog) => void dialog.accept());
    await leader.getByRole("button", { name: "End session" }).click();
    await expect(
      projector.getByRole("heading", { name: "Session ended", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(projector.locator(".projector-screen .song-line")).toHaveCount(
      0,
    );
    await expect(projector.locator(".projector-screen")).toHaveAttribute(
      "data-connected",
      "false",
    );
    expect(
      await projector.evaluate(
        (room) => [
          localStorage.getItem(`musicociel.session.${room}`),
          localStorage.getItem(`musicociel.sessionVersion.${room}`),
          localStorage.getItem(`musicociel.viewed.${room}`),
          localStorage.getItem(`musicociel.pendingPlan.${room}`),
        ],
        roomId,
      ),
    ).toEqual([null, null, null, null]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("projector retries a pinned song after a transient download failure", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E projector retry admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  const roomId = await startSession(page, server, "Projector retry");
  const entry = await page.evaluate((room) => {
    const raw = localStorage.getItem(`musicociel.session.${room}`);
    const snapshot = raw ? JSON.parse(raw) : undefined;
    return snapshot?.plan?.find(
      (item: { id: string }) => item.id === snapshot?.state?.entry,
    );
  }, roomId);
  if (!entry) throw new Error("Session has no current plan entry");

  await page.evaluate(async ({ library, commit, path }) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("musicociel-publications", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction("snapshots", "readwrite");
    transaction
      .objectStore("snapshots")
      .delete(`${library}\0${commit}\0${path}`);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    database.close();
  }, entry);

  let snapshotRequests = 0;
  let failedSnapshotRequests = 0;
  let allowSnapshotLoad = false;
  await page.route("**/api/libraries/e2e/at/**", async (route) => {
    snapshotRequests += 1;
    if (!allowSnapshotLoad) {
      await route.fulfill({ status: 503, body: "temporary failure" });
      failedSnapshotRequests += 1;
    } else {
      await route.continue();
    }
  });
  await page.goto("about:blank");
  let allowReconnect = false;
  let projectorConnections = 0;
  let closeProjectorSocket: (() => Promise<void>) | undefined;
  await page.routeWebSocket("**/ws", async (socket) => {
    projectorConnections += 1;
    if (projectorConnections === 1 || allowReconnect) {
      socket.connectToServer();
      if (projectorConnections === 1)
        closeProjectorSocket = () => socket.close();
    } else {
      await socket.close();
    }
  });
  await page.goto(
    `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
  );
  await expect.poll(() => snapshotRequests).toBeGreaterThan(0);
  await expect.poll(() => failedSnapshotRequests).toBeGreaterThan(0);
  await expect(page.locator(".projector-screen .song-line")).toHaveCount(0);

  if (!closeProjectorSocket)
    throw new Error("Projector WebSocket was not initialized");
  await closeProjectorSocket();
  await expect(page.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "false",
  );
  allowSnapshotLoad = true;
  allowReconnect = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "true",
    { timeout: 15_000 },
  );
  await expect(
    page.locator(".projector-screen .song-line").first(),
  ).toBeVisible({ timeout: 15_000 });
  expect(snapshotRequests).toBeGreaterThan(1);
});
