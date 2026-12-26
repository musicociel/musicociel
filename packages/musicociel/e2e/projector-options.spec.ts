import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  createAccessLink,
  desktopViewport,
  openAccessLinks,
  openSessionPanel,
  redeemServerLink,
  startSession,
} from "./helpers.js";

const screenshotDirectory = process.env.MUSICOCIEL_PHASE3_SHOTS;

async function capture(page: Page, name: string) {
  if (!screenshotDirectory) return;
  await mkdir(screenshotDirectory, { recursive: true });
  await page.screenshot({ path: join(screenshotDirectory, name) });
}

test("projector options and OBS named displays follow live sessions", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];

  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E phase three admin",
    rights: ["admin"],
  });
  const displayLink = await createAccessLink(page, {
    label: "E2E phase three display",
    preset: "display",
  });
  const leaderContext = await browser.newContext({
    serviceWorkers: "allow",
    viewport: desktopViewport,
  });
  contexts.push(leaderContext);

  try {
    const leader = await leaderContext.newPage();
    await redeemServerLink(leader, server, adminLink.secret);
    const room = await startSession(
      leader,
      server,
      "Phase three leader",
      server.localUrl,
      "e2e.setlist.musicociel",
    );
    const backgroundUpload = await leader.evaluate(async (contents) => {
      const token = localStorage.getItem("musicociel.deviceToken");
      const response = await fetch(
        "/api/libraries/e2e/files/phase3-background.svg",
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token ?? ""}`,
            "Content-Type": "image/svg+xml",
          },
          body: contents,
        },
      );
      return response.status;
    }, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><defs><linearGradient id="g"><stop stop-color="#17324d"/><stop offset="1" stop-color="#9d5c63"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/></svg>`);
    expect(backgroundUpload).toBe(200);

    const projector = await leaderContext.newPage();
    await projector.setViewportSize({ width: 1280, height: 720 });
    await projector.goto(
      `${server.localUrl}/projector?room=${encodeURIComponent(room)}`,
    );
    await expect(
      projector.locator(".projector-screen .song-line").first(),
    ).toBeVisible({ timeout: 15_000 });
    await projector.mouse.move(12, 12);
    await projector.getByRole("button", { name: "Projector settings" }).click();
    const settings = projector.getByRole("region", {
      name: "Projector settings",
    });
    await settings.getByLabel("Show title").check();
    await settings
      .getByLabel("Library background")
      .selectOption({ label: "e2e · phase3-background.svg" });
    await expect(projector.locator(".projector-title")).toBeVisible();
    await expect
      .poll(() =>
        projector
          .locator(".projector-backdrop")
          .evaluate((element) =>
            getComputedStyle(element).backgroundImage.includes("blob:"),
          ),
      )
      .toBe(true);
    await projector.getByRole("button", { name: "Projector settings" }).click();
    await capture(
      projector,
      "projector-header-library-background-1280x720.png",
    );

    await projector.getByRole("button", { name: "Projector settings" }).click();
    const settingsAgain = projector.getByRole("region", {
      name: "Projector settings",
    });
    const backgroundImage = () =>
      projector
        .locator(".projector-backdrop")
        .evaluate((element) => getComputedStyle(element).backgroundImage);
    const libraryBackground = await backgroundImage();
    await settingsAgain.locator('input[type="file"]').setInputFiles({
      name: "local-background.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5qO2kAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expect(settingsAgain.getByLabel("Library background")).toHaveValue(
      "local",
    );
    await expect(settingsAgain.locator('input[type="file"]')).toHaveValue("");
    await expect.poll(backgroundImage).not.toBe(libraryBackground);
    await expect.poll(backgroundImage).toContain("blob:");
    await settingsAgain.getByLabel("Library background").selectOption("");
    await expect(projector.locator(".projector-backdrop")).toHaveCount(0);
    await projector.reload();
    await expect(projector.locator(".projector-backdrop")).toHaveCount(0);

    const obs = await leaderContext.newPage();
    await obs.setViewportSize({ width: 1280, height: 720 });
    await obs.goto(`${server.localUrl}/obs?room=${encodeURIComponent(room)}`);
    await expect(obs.locator(".obs-overlay .song-line").first()).toBeVisible({
      timeout: 15_000,
    });
    await obs.evaluate(() => {
      document.documentElement.style.setProperty(
        "background-color",
        "#fff",
        "important",
      );
      document.documentElement.style.setProperty(
        "background-image",
        "repeating-conic-gradient(#b8b8b8 0% 25%, #fff 0% 50%)",
        "important",
      );
      document.documentElement.style.setProperty(
        "background-size",
        "32px 32px",
        "important",
      );
    });
    await expect(obs.locator(".obs-overlay")).toHaveClass(/obs-lower/u);
    await expect(obs.locator("header, button")).toHaveCount(0);
    await expect(obs.locator(".obs-overlay .song-section h2")).toBeHidden();
    await expect(obs.locator(".obs-overlay .reader")).toHaveCSS(
      "column-count",
      "1",
    );
    const viewport = obs.viewportSize();
    if (!viewport) throw new Error("OBS viewport is unavailable");
    const lineBounds = await obs
      .locator(".obs-overlay .song-line")
      .evaluateAll((lines) =>
        lines.map((line) => {
          const rect = line.getBoundingClientRect();
          return {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            scrollWidth: line.scrollWidth,
            clientWidth: line.clientWidth,
          };
        }),
      );
    expect(lineBounds.length).toBeGreaterThan(0);
    for (const bounds of lineBounds) {
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.top).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(viewport.width);
      expect(bounds.bottom).toBeLessThanOrEqual(viewport.height);
      expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth + 1);
    }
    await expect(obs.locator("body")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await expect(obs.locator(".obs-overlay")).toContainText(/Amazing grace/iu);
    await capture(obs, "obs-lower-third-transparent-checkerboard.png");
    await leader.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await leader.keyboard.press("PageDown");
    await expect(obs.locator(".obs-overlay")).toContainText(/Twas grace/iu);

    const displayContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(displayContext);
    const display = await displayContext.newPage();
    await display.setViewportSize({ width: 1280, height: 720 });
    const displayJoin = new URL("/join", server.localUrl);
    displayJoin.searchParams.set("display", "obs");
    displayJoin.hash = `s=${encodeURIComponent(displayLink.secret)}`;
    await display.goto(displayJoin.href);
    await display.waitForURL((url) => url.pathname === "/display", {
      timeout: 15_000,
    });
    await expect(
      display.getByRole("heading", { name: "Waiting for a session" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(display.getByLabel("Display mode")).toHaveValue("obs");
    await capture(display, "display-waiting-1280x720.png");

    await leader.setViewportSize({ width: 360, height: 640 });
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const displays = leader.getByRole("region", { name: "Displays" });
    await expect(displays).toBeVisible();
    const displayToggle = leader.getByRole("checkbox", {
      name: /^Show this session: [0-9A-F]{4}-[0-9A-F]{2}$/u,
    });
    await displayToggle.check();
    await expect(displayToggle).toBeChecked();
    const displayToggleBox = await displayToggle.boundingBox();
    let releaseDisplayLoad!: () => void;
    let displayLoadStarted!: () => void;
    const displayLoadGate = new Promise<void>((resolve) => {
      releaseDisplayLoad = resolve;
    });
    const displayLoadStartedPromise = new Promise<void>((resolve) => {
      displayLoadStarted = resolve;
    });
    const displayResponse = leader.waitForResponse((response) =>
      response.url().endsWith("/api/displays"),
    );
    await leader.route("**/api/displays", async (route) => {
      displayLoadStarted();
      await displayLoadGate;
      await route.continue();
    });
    await leader.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await displayLoadStartedPromise;
    const displayToggleDuringLoad = await displayToggle.boundingBox();
    releaseDisplayLoad();
    await displayResponse;
    await leader.unroute("**/api/displays");
    expect(displayToggleDuringLoad).toEqual(displayToggleBox);
    expect(await displayToggle.boundingBox()).toEqual(displayToggleBox);
    await expect(
      display.locator(".obs-overlay .song-line").first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(display.locator(".projector-screen")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await expect(display.locator("body")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await displays.scrollIntoViewIfNeeded();
    await capture(leader, "session-share-displays-360x640.png");
    await displayToggle.uncheck();
    await expect(
      display.getByRole("heading", { name: "Waiting for a session" }),
    ).toBeVisible({ timeout: 15_000 });
    let releaseProjectorLoad!: () => void;
    let projectorLoadStarted!: () => void;
    const projectorLoadGate = new Promise<void>((resolve) => {
      releaseProjectorLoad = resolve;
    });
    const projectorLoadStartedPromise = new Promise<void>((resolve) => {
      projectorLoadStarted = resolve;
    });
    const projectorResponse = display.waitForResponse((response) =>
      response.url().endsWith("/api/libraries"),
    );
    await display.route("**/api/libraries", async (route) => {
      projectorLoadStarted();
      await projectorLoadGate;
      await route.continue();
    });
    await display.getByLabel("Display mode").selectOption("projector");
    await expect(display.getByLabel("Display mode")).toHaveValue("projector");
    await projectorLoadStartedPromise;
    await display.mouse.move(12, 12);
    await display.getByRole("button", { name: "Projector settings" }).click();
    const projectorSettings = display.getByRole("region", {
      name: "Projector settings",
    });
    await expect(projectorSettings).toBeVisible();
    await expect(projectorSettings.getByRole("status")).toBeVisible();
    const titleToggle = projectorSettings.getByRole("checkbox");
    const titleToggleBox = await titleToggle.boundingBox();
    releaseProjectorLoad();
    await projectorResponse;
    await display.unroute("**/api/libraries");
    expect(await titleToggle.boundingBox()).toEqual(titleToggleBox);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
