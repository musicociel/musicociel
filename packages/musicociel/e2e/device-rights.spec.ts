import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  createAccessLink,
  joinSession,
  openSessionPanel,
  redeemServerLink,
  startSession,
} from "./helpers.js";

async function createPrivateSong(page: Page, baseUrl: string): Promise<void> {
  const created = await page.request.post(`${baseUrl}/api/libraries`, {
    data: { name: "private", public: false },
  });
  expect(created.status()).toBe(201);

  const response = await page.request.get(`${baseUrl}/api/libraries`);
  expect(response.status()).toBe(200);
  const libraries = (await response.json()) as Array<{
    name: string;
    head: string;
  }>;
  const library = libraries.find(({ name }) => name === "private");
  expect(library).toBeDefined();
  const song = await page.request.put(
    `${baseUrl}/api/libraries/private/files/songs/private.cho`,
    {
      headers: { "X-Base-Commit": library!.head },
      data: "{title: Private Song}\n\n[C]Private lyrics\n",
    },
  );
  expect(song.status()).toBe(200);
  await page.goto(baseUrl);
}

test("admins manage visible device rights without exposing unrelated grants", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  const screenshotDirectory = process.env.MUSICOCIEL_PHASE4_SHOTS;
  const restrictedBaseUrl = `http://musicociel-test.localhost:${server.port}`;
  try {
    await createPrivateSong(page, server.localUrl);
    const bootstrapLink = await createAccessLink(page, {
      label: "Phase 4 A bootstrap",
      scope: "server",
      rights: ["createSessions"],
      additionalGrants: [
        { scope: "library:e2e", rights: ["view"] },
        { scope: "library:private", rights: ["admin"] },
      ],
    });
    const aContext = await browser.newContext({ serviceWorkers: "allow" });
    contexts.push(aContext);
    const aPage = await aContext.newPage();
    await redeemServerLink(
      aPage,
      server,
      bootstrapLink.secret,
      restrictedBaseUrl,
    );
    const roomId = await startSession(
      aPage,
      server,
      "Phase 4 A",
      restrictedBaseUrl,
    );
    const sessionTitle = await aPage.evaluate(async (id) => {
      const response = await fetch("/api/sessions");
      const sessions = (await response.json()) as Array<{
        id: string;
        title?: string;
      }>;
      return sessions.find((session) => session.id === id)?.title ?? id;
    }, roomId);
    expect(sessionTitle).not.toBe(roomId);
    await openSessionPanel(aPage);
    const adminLink = await createAccessLink(aPage, {
      label: "Phase 4 scoped admin",
      scope: `session:${roomId}`,
      rights: ["admin"],
      additionalGrants: [{ scope: "library:private", rights: ["admin"] }],
    });
    const followLink = await createAccessLink(aPage, {
      label: "Phase 4 follow",
      scope: `session:${roomId}`,
      preset: "follow",
    });
    const bContext = await browser.newContext({ serviceWorkers: "allow" });
    contexts.push(bContext);
    const bPage = await joinSession(
      bContext,
      server,
      followLink.secret,
      "Phase 4 B",
      { baseUrl: restrictedBaseUrl },
    );

    await aPage.goto(`${restrictedBaseUrl}/devices`);
    await aPage.getByRole("tab", { name: "Devices", exact: true }).click();
    const bCard = aPage.locator("#access-devices-tab li").filter({
      hasText: "Phase 4 B",
    });
    const ownCard = aPage.locator("#access-devices-tab li").filter({
      hasText: "Phase 4 A",
    });
    await expect(bCard).toBeVisible();
    await expect(
      ownCard.getByText("This device", { exact: true }),
    ).toBeVisible();
    await expect(
      ownCard.getByRole("button", { name: /Phase 4 A/u }),
    ).toHaveCount(0);
    const bExpand = bCard.getByRole("button", { name: /Phase 4 B/u });
    await expect(bExpand).toHaveAttribute("aria-expanded", "false");
    await expect(
      aPage.locator("#access-devices-tab li button[aria-expanded]"),
    ).toHaveCount(1);
    await expect(
      aPage.locator('#access-devices-tab li button[aria-expanded="true"]'),
    ).toHaveCount(0);
    await expect(bCard).toContainText(`Session: ${sessionTitle}: View`);
    await bExpand.click();
    await expect(bExpand).toHaveAttribute("aria-expanded", "true");
    const librarySection = bCard.locator("section").filter({
      hasText: "Private",
    });
    const viewRight = librarySection.getByRole("checkbox", {
      name: "View",
      exact: true,
    });
    await viewRight.check();
    await expect(viewRight).toBeChecked();

    if (screenshotDirectory) {
      await mkdir(screenshotDirectory, { recursive: true });
      await aPage.setViewportSize({ width: 320, height: 640 });
      await aPage.screenshot({
        path: join(screenshotDirectory, "devices-320x640.png"),
        fullPage: true,
      });
      await bExpand.click();
      await expect(bExpand).toHaveAttribute("aria-expanded", "false");
      await aPage.setViewportSize({ width: 1280, height: 800 });
      await aPage.screenshot({
        path: join(screenshotDirectory, "devices-1280x800.png"),
        fullPage: true,
      });
      await bExpand.click();
    }
    await expect(bExpand).toHaveAttribute("aria-expanded", "true");

    await bPage.goto(`${restrictedBaseUrl}/lib/private/song/songs/private.cho`);
    await expect(bPage.getByText("Private lyrics").first()).toBeVisible();
    await viewRight.uncheck();
    await expect(viewRight).not.toBeChecked();

    const cContext = await browser.newContext({ serviceWorkers: "allow" });
    contexts.push(cContext);
    const cPage = await joinSession(
      cContext,
      server,
      adminLink.secret,
      "Phase 4 C",
      { baseUrl: restrictedBaseUrl },
    );
    await cPage.goto(`${restrictedBaseUrl}/devices`);
    await cPage.getByRole("tab", { name: "Devices", exact: true }).click();
    const aCard = cPage.locator("#access-devices-tab li").filter({
      hasText: "Phase 4 A",
    });
    await expect(aCard).toBeVisible();
    await expect(aCard.locator("button[aria-expanded]")).toHaveCount(0);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
