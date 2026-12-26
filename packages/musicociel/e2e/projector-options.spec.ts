import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  desktopViewport,
  openSessionPanel,
  startSession,
} from "./helpers.js";

const screenshotDirectory = process.env.MUSICOCIEL_PHASE3_SHOTS;

async function capture(page: Page, name: string) {
  if (!screenshotDirectory) return;
  await mkdir(screenshotDirectory, { recursive: true });
  await page.screenshot({ path: join(screenshotDirectory, name) });
}

test("projector options and paired displays follow live sessions", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  try {
    await authenticateAsAdmin(page, server);
    const room = await startSession(
      page,
      server,
      "Phase three leader",
      server.localUrl,
      "e2e.setlist.musicociel",
    );
    const backgroundUpload = await page.evaluate(async (contents) => {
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
    }, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#17324d"/></svg>`);
    expect(backgroundUpload).toBe(200);

    const projector = await page.context().newPage();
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
    await capture(
      projector,
      "projector-header-library-background-1280x720.png",
    );

    const pairingResponse = await page.request.post(
      `${server.localUrl}/api/auth/clients/pair`,
      {
        data: {
          label: "Phase three display",
          kind: "display",
          grants: [
            { scope: "library:e2e", roles: ["viewer"] },
            { scope: `session:${room}`, roles: ["follower"] },
          ],
        },
      },
    );
    expect(pairingResponse.status()).toBe(201);
    const { pairing } = (await pairingResponse.json()) as {
      pairing: { secret: string };
    };
    const displayContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(displayContext);
    const display = await displayContext.newPage();
    const redeemedResponse = display.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/clients/pair/redeem" &&
        response.request().method() === "POST",
    );
    await display.setViewportSize({ width: 1280, height: 720 });
    await display.goto(
      `${server.localUrl}/join#c=${encodeURIComponent(pairing.secret)}`,
    );
    const continueLink = display.getByRole("link", {
      name: "Continue",
      exact: true,
    });
    await expect(continueLink).toBeVisible();
    await continueLink.click();
    const redeemed = await redeemedResponse;
    expect(redeemed.status()).toBe(200);
    const { client } = (await redeemed.json()) as {
      client: { id: string };
    };
    await display.waitForURL((url) => url.pathname === "/display");

    const outputGrant = await page.request.put(
      `${server.localUrl}/api/auth/grants`,
      {
        data: {
          subject: `client:${client.id}`,
          scope: `display:${client.id}`,
          roles: ["output"],
        },
      },
    );
    expect(outputGrant.status()).toBe(200);
    const groupResponse = await page.request.post(
      `${server.localUrl}/api/display-groups`,
      {
        data: {
          name: "Phase three screens",
          displayClientIds: [client.id],
        },
      },
    );
    expect(groupResponse.status()).toBe(201);

    await expect(
      display.getByRole("heading", { name: "Waiting for a session" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(display.getByLabel("Display mode")).toHaveValue("projector");
    await display.getByLabel("Display mode").selectOption("obs");
    await expect(display.getByLabel("Display mode")).toHaveValue("obs");
    await capture(display, "display-waiting-1280x720.png");

    await page.setViewportSize({ width: 360, height: 640 });
    await openSessionPanel(page);
    await page.getByRole("tab", { name: "Share", exact: true }).click();
    const displays = page
      .getByRole("heading", {
        name: "Display Groups",
        exact: true,
      })
      .locator("xpath=ancestor::section[1]");
    await expect(displays).toBeVisible();
    await displays.getByRole("button", { name: "Cast here" }).click();
    await expect(displays.getByText("Casting", { exact: true })).toBeVisible();
    await expect(
      display.locator(".obs-overlay .song-line").first(),
    ).toBeVisible({ timeout: 15_000 });
    await capture(page, "session-share-displays-360x640.png");
  } finally {
    await Promise.all(
      contexts.flatMap((context) =>
        context.pages().map((contextPage) => contextPage.close()),
      ),
    );
    await Promise.all(contexts.map((context) => context.close()));
  }
});
