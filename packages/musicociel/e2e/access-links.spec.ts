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
  revokeAccessLink,
  startSession,
  waitForConnection,
  waitForCurrentSong,
} from "./helpers.js";

async function closeContexts(contexts: BrowserContext[]): Promise<void> {
  await Promise.all(contexts.map((context) => context.close()));
}

test("links join the right people and refresh their visible QR", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E server admin",
    rights: ["admin", "edit", "createSessions"],
  });
  const leaderContext = await browser.newContext({
    serviceWorkers: "block",
    viewport: desktopViewport,
  });
  contexts.push(leaderContext);

  try {
    const leaderPage = await leaderContext.newPage();
    await redeemServerLink(
      leaderPage,
      { ...server, url: server.localUrl },
      adminLink.secret,
    );
    await startSession(leaderPage, server, "Leader", server.localUrl);

    await leaderPage.route("**/server.json", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          urls: [
            "http://follow-a.example.test:8080",
            "http://follow-b.example.test:8080",
          ],
        }),
      }),
    );
    await leaderPage.reload();
    await waitForConnection(leaderPage, true);
    await waitForCurrentSong(leaderPage);
    await openSessionPanel(leaderPage);
    await leaderPage.getByRole("tab", { name: "Share", exact: true }).click();
    await createAccessLink(leaderPage, {
      label: "QR address refresh",
      preset: "follow",
    });
    const qrCard = leaderPage
      .locator("#session-share-tab li")
      .filter({ hasText: "QR address refresh" });
    const qrImage = qrCard.getByRole("img");
    await expect(qrImage).toBeVisible();
    const previousQr = await qrImage.getAttribute("src");
    const addressSelect = leaderPage.locator("#session-share-tab select");
    await expect(addressSelect).toBeVisible();
    await expect(addressSelect).toHaveValue(
      "http://follow-a.example.test:8080",
    );
    await addressSelect.selectOption("http://follow-b.example.test:8080");
    await expect
      .poll(async () => (await qrImage.getAttribute("src")) !== previousQr)
      .toBe(true);
    await qrCard.getByRole("button", { name: "Hide QR" }).click();
    await revokeAccessLink(leaderPage, "QR address refresh", false);

    const followLink = await createAccessLink(leaderPage, {
      label: "E2E follow",
      preset: "follow",
    });
    const slidesLink = await createAccessLink(leaderPage, {
      label: "E2E slides",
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
    const restrictedBaseUrl = `http://musicociel-test.localhost:${server.port}`;
    const follower = await joinSession(
      followerContext,
      server,
      followLink.secret,
      "Follower",
      { baseUrl: restrictedBaseUrl },
    );
    const slideController = await joinSession(
      slidesContext,
      server,
      slidesLink.secret,
      "Slide controller",
      { baseUrl: restrictedBaseUrl },
    );
    expect(followLink.rights).toEqual(["view"]);
    expect(slidesLink.rights).toEqual(["view", "setSlide"]);
    await expect(
      follower.getByRole("button", { name: "Next slide" }),
    ).toHaveCount(0);
    await expect(
      slideController.getByRole("button", { name: "Next slide" }),
    ).toBeVisible();

    await openSessionPanel(leaderPage);
    await leaderPage.getByRole("tab", { name: "People", exact: true }).click();
    const followerRow = leaderPage
      .locator("li")
      .filter({ hasText: "Follower" });
    await expect(
      followerRow.getByText("Follower", { exact: true }),
    ).toBeVisible();
    await expect(
      followerRow.getByRole("checkbox", { name: "View", exact: true }),
    ).toBeChecked();
    await expect(
      followerRow.getByRole("checkbox", {
        name: "Set current slide",
        exact: true,
      }),
    ).not.toBeChecked();
    await followerContext.setOffline(true);
    await waitForConnection(follower, false);
    await followerRow
      .getByRole("checkbox", { name: "Set current slide" })
      .check();
    await followerContext.setOffline(false);
    await waitForConnection(follower, true);
    await expect(
      follower.getByRole("button", { name: "Next slide" }),
    ).toBeVisible();

    await leaderPage.getByRole("tab", { name: "Share", exact: true }).click();
    const shareOnlyLink = await createAccessLink(leaderPage, {
      label: "E2E share only",
      preset: "custom",
      rights: ["view", "share"],
    });
    await createAccessLink(leaderPage, {
      label: "E2E co-leader created by another device",
      preset: "custom",
      rights: [
        "view",
        "setSong",
        "setSlide",
        "editPlan",
        "listParticipants",
        "manageRights",
        "share",
      ],
    });
    const shareOnlyContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(shareOnlyContext);
    const shareOnlyPage = await joinSession(
      shareOnlyContext,
      server,
      shareOnlyLink.secret,
      "Share only",
      { baseUrl: restrictedBaseUrl },
    );
    await openSessionPanel(shareOnlyPage);
    await shareOnlyPage
      .getByRole("tab", { name: "Share", exact: true })
      .click();
    const shareOnlyCard = shareOnlyPage
      .locator("#session-share-tab li")
      .filter({ hasText: "E2E share only" });
    const coLeaderCard = shareOnlyPage
      .locator("#session-share-tab li")
      .filter({ hasText: "E2E co-leader created by another device" });
    await expect(coLeaderCard).toBeVisible();
    await expect(
      coLeaderCard.getByRole("button", { name: "Revoke link" }),
    ).toHaveCount(0);
    const ownLink = await createAccessLink(shareOnlyPage, {
      label: "E2E share-only own link",
      preset: "custom",
      rights: ["view", "share"],
    });
    const ownCard = shareOnlyPage
      .locator("#session-share-tab li")
      .filter({ hasText: ownLink.label });
    await ownCard.getByRole("button", { name: "Revoke link" }).click();
    const revokeDialog = shareOnlyPage.getByRole("dialog", {
      name: "Revoke link",
    });
    await expect(
      revokeDialog.getByLabel("Also remove access granted by this link", {
        exact: true,
      }),
    ).toHaveCount(0);
    const [revokeResponse] = await Promise.all([
      shareOnlyPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.startsWith("/api/auth/links/") &&
          response.request().method() === "DELETE",
      ),
      revokeDialog.getByRole("button", { name: "Revoke", exact: true }).click(),
    ]);
    expect([200, 204]).toContain(revokeResponse.status());
    await expect(ownCard).toHaveCount(0);
    await expect(shareOnlyCard).toBeVisible();

    await closeSessionPanel(leaderPage);
  } finally {
    await closeContexts(contexts);
  }
});

test("revoking a session link clears the device cache", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E revocation admin",
    rights: ["admin", "edit", "createSessions"],
  });
  const leaderContext = await browser.newContext({
    serviceWorkers: "allow",
    viewport: desktopViewport,
  });
  contexts.push(leaderContext);

  try {
    const leaderPage = await leaderContext.newPage();
    await redeemServerLink(leaderPage, server, adminLink.secret);
    const roomId = await startSession(leaderPage, server, "Revocation leader");
    await openSessionPanel(leaderPage);
    await leaderPage.getByRole("tab", { name: "Share", exact: true }).click();
    const link = await createAccessLink(leaderPage, {
      label: "E2E revoked session",
      preset: "follow",
    });
    const revokedContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    contexts.push(revokedContext);
    const revokedPage = await joinSession(
      revokedContext,
      server,
      link.secret,
      "Revoked device",
      {
        baseUrl: `http://musicociel-test.localhost:${server.port}`,
      },
    );
    expect(
      Boolean(
        await revokedPage.evaluate(
          (room) => localStorage.getItem(`musicociel.session.${room}`),
          roomId,
        ),
      ),
    ).toBe(true);

    await revokeAccessLink(leaderPage, "E2E revoked session", true);
    const denied = revokedPage.getByRole("heading", {
      name: "You no longer have access to this session.",
    });
    await expect(denied).toBeVisible({ timeout: 15_000 });
    await expect(
      revokedPage.getByRole("link", { name: "Go home" }),
    ).toBeVisible();
    await expect(revokedPage.locator(".session-song .song-line")).toHaveCount(
      0,
    );
    expect(
      await revokedPage.evaluate(
        (room) => localStorage.getItem(`musicociel.session.${room}`),
        roomId,
      ),
    ).toBeNull();

    await revokedPage.reload();
    await expect(denied).toBeVisible({ timeout: 15_000 });
  } finally {
    await closeContexts(contexts);
  }
});
