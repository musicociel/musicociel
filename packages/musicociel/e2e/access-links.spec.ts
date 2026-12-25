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

test("manual copy URL follows the selected session address", async ({
  page,
  server,
}) => {
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const requestUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (new URL(requestUrl, location.href).pathname === "/server.json")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              urls: [
                "http://follow-a.example.test",
                "http://follow-b.example.test",
              ],
            }),
            { headers: { "Content-Type": "application/json" } },
          ),
        );
      return nativeFetch(input, init);
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => Promise.reject(new Error("unavailable")),
      },
    });
    document.execCommand = () => false;
  });
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E manual address admin",
    rights: ["admin", "edit", "createSessions"],
  });
  await redeemServerLink(page, server, adminLink.secret);
  await startSession(page, server, "Manual address");
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Share", exact: true }).click();
  await createAccessLink(page, {
    label: "E2E manual address link",
    preset: "follow",
  });

  const card = page
    .locator("li")
    .filter({ hasText: "E2E manual address link" });
  await card.getByRole("button", { name: "Copy access link" }).click();
  await card.getByRole("button", { name: "Copy follow link" }).click();
  const addressSelector = page.getByLabel("Phone-friendly address");
  const addresses = await addressSelector
    .locator("option")
    .evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value),
    );
  expect(addresses.length).toBeGreaterThan(1);
  const initialAddress = await addressSelector.inputValue();
  const manualCopy = card.getByRole("textbox", {
    name: "Copy this link manually",
  });
  await expect
    .poll(async () => new URL(await manualCopy.inputValue()).origin)
    .toBe(new URL(initialAddress).origin);
  const nextAddress = addresses.find((address) => address !== initialAddress);
  if (!nextAddress) throw new Error("A second server address is unavailable");
  await addressSelector.selectOption(nextAddress);
  await expect
    .poll(async () => new URL(await manualCopy.inputValue()).origin)
    .toBe(new URL(nextAddress).origin);
});

test("multi-scope links are editable and rotation invalidates old secrets", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  await openAccessLinks(page, server);
  const adminLink = await createAccessLink(page, {
    label: "E2E multi-scope admin",
    rights: ["admin", "edit", "createSessions"],
  });
  const leaderContext = await browser.newContext({
    serviceWorkers: "allow",
    viewport: desktopViewport,
  });
  contexts.push(leaderContext);

  try {
    const leader = await leaderContext.newPage();
    await redeemServerLink(
      leader,
      { ...server, url: server.localUrl },
      adminLink.secret,
    );
    const roomId = await startSession(leader, server, "Multi-scope leader");
    await openSessionPanel(leader);
    await leader.getByRole("tab", { name: "Share", exact: true }).click();
    const embeddedLink = await createAccessLink(leader, {
      label: "E2E embedded session",
      preset: "follow",
    });
    const embeddedCard = leader.getByRole("listitem").filter({
      has: leader.getByText("E2E embedded session", { exact: true }),
    });
    await expect(embeddedCard.getByText(/^Session:/u)).toHaveCount(0);
    expect(embeddedLink.grants).toEqual([
      { scope: `session:${roomId}`, rights: ["view"] },
    ]);

    const screenshots = process.env.ACCESS_LINKS_SHOT_DIR;
    if (screenshots) {
      await leader.setViewportSize({ width: 320, height: 640 });
      await leader.screenshot({ path: `${screenshots}/session-share-320.png` });
    }

    await leader.goto(`${server.localUrl}/devices`);
    const link = await createAccessLink(leader, {
      label: "E2E multi-scope",
      rights: ["edit"],
      additionalGrants: [{ scope: "library:e2e", rights: ["admin"] }],
    });
    expect(link.grants).toEqual(
      expect.arrayContaining([
        { scope: "server", rights: ["edit"] },
        { scope: "library:e2e", rights: ["admin"] },
      ]),
    );

    await leader.goto(`${server.localUrl}/devices`);
    const card = leader
      .getByRole("listitem")
      .filter({ has: leader.getByText(link.label, { exact: true }) });
    await expect(card).toBeVisible();
    if (screenshots) {
      await leader.setViewportSize({ width: 1280, height: 800 });
      await leader.screenshot({ path: `${screenshots}/access-1280x800.png` });
    }
    await leader.setViewportSize({ width: 320, height: 640 });
    const actionNames = [
      "Copy access link",
      "Show QR",
      "Duplicate link",
      "Rotate secret",
      "Edit link",
      "Revoke link",
    ];
    const actionBoxes = await Promise.all(
      actionNames.map((name) =>
        card.getByRole("button", { name }).boundingBox(),
      ),
    );
    const actionTops = actionBoxes.map((box) => {
      expect(box).not.toBeNull();
      return box!.y;
    });
    expect(Math.max(...actionTops) - Math.min(...actionTops)).toBeLessThan(1);
    if (screenshots)
      await leader.screenshot({ path: `${screenshots}/access-320x640.png` });
    await card.getByRole("button", { name: "Edit link" }).click();
    const dialog = leader.getByRole("dialog", { name: "Create access link" });
    await expect(dialog.getByText(/join afterwards/i)).toBeVisible();
    const libraryGrant = dialog.locator("fieldset section").nth(1);
    const adminRight = libraryGrant.getByLabel("Administer library", {
      exact: true,
    });
    const editRight = libraryGrant.getByLabel("Edit library", { exact: true });
    const viewRight = libraryGrant.getByLabel("View", { exact: true });
    await adminRight.check();
    await expect(editRight).toBeChecked();
    await expect(editRight).toBeDisabled();
    await expect(viewRight).toBeChecked();
    await expect(viewRight).toBeDisabled();
    if (screenshots) {
      await libraryGrant.scrollIntoViewIfNeeded();
      await leader.screenshot({
        path: `${screenshots}/library-admin-dialog-320x640.png`,
      });
    }
    await adminRight.uncheck();
    await expect(editRight).toBeChecked();
    await expect(editRight).toBeEnabled();
    await expect(viewRight).toBeChecked();
    await expect(viewRight).toBeDisabled();
    await editRight.uncheck();
    await expect(viewRight).toBeChecked();
    await expect(viewRight).toBeEnabled();
    await dialog.getByLabel("Link name").fill("E2E updated multi-scope");
    const [updated] = await Promise.all([
      leader.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname.includes("/api/auth/links/"),
      ),
      dialog.getByRole("button", { name: "Save", exact: true }).click(),
    ]);
    expect(updated.status()).toBe(200);
    const updatedCard = leader
      .locator("li")
      .filter({ hasText: "E2E updated multi-scope" });
    await expect(updatedCard).toBeVisible();

    leader.once("dialog", (event) => void event.accept());
    const [rotatedResponse] = await Promise.all([
      leader.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith("/rotate"),
      ),
      updatedCard.getByRole("button", { name: "Rotate secret" }).click(),
    ]);
    expect(rotatedResponse.status()).toBe(200);
    const rotated = (await rotatedResponse.json()) as { secret: string };
    const deviceResponse = await leader.request.post(
      `${server.localUrl}/api/auth/device`,
      { data: { name: "Rotation probe" } },
    );
    const device = (await deviceResponse.json()) as { token: string };
    const redeem = (secret: string) =>
      leader.request.post(`${server.localUrl}/api/auth/links/redeem`, {
        headers: { Authorization: `Bearer ${device.token}` },
        data: { secret },
      });
    expect((await redeem(link.secret)).status()).toBe(401);
    expect((await redeem(rotated.secret)).status()).toBe(200);
  } finally {
    await closeContexts(contexts);
  }
});

test("invalid max-use values cannot become unlimited", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  await page.getByRole("button", { name: "Create access link" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Maximum uses", { exact: true }).fill("1.5");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("whole number");
  await expect(dialog).toBeVisible();
});

test("duplicating an access link preserves its max-use limit", async ({
  page,
  server,
}) => {
  await openAccessLinks(page, server);
  await page.getByRole("button", { name: "Create access link" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Link name").fill("Limited link");
  await dialog.getByLabel("Maximum uses", { exact: true }).fill("7");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();

  const card = page.getByRole("listitem").filter({ hasText: "Limited link" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Duplicate link" }).click();
  const duplicateDialog = page.getByRole("dialog");
  await expect(
    duplicateDialog.getByLabel("Maximum uses", { exact: true }),
  ).toHaveValue("7");
});

test("links join the right people and are listed centrally", async ({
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
    const roomId = await startSession(
      leaderPage,
      server,
      "Leader",
      server.localUrl,
    );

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
    await leaderPage.goto(
      `${server.localUrl}/devices?scope=session:${encodeURIComponent(roomId)}`,
    );
    const qrCard = leaderPage
      .locator("li")
      .filter({ hasText: "QR address refresh" });
    await qrCard.getByRole("button", { name: "Show QR" }).click();
    const qrImage = qrCard.getByRole("img");
    await expect(qrCard).toBeVisible();
    await expect(qrImage).toBeVisible();
    await leaderPage.getByRole("button", { name: "Hide QR" }).click();
    await qrCard.getByRole("button", { name: "Show QR" }).click();
    await expect(qrImage).toBeVisible();
    await leaderPage.getByRole("button", { name: "Hide QR" }).click();
    await revokeAccessLink(leaderPage, "QR address refresh");
    await leaderPage.goto(`${server.localUrl}/session/${roomId}`);
    await openSessionPanel(leaderPage);
    await leaderPage.getByRole("tab", { name: "Share", exact: true }).click();

    const followLink = await createAccessLink(leaderPage, {
      label: "E2E follow",
      preset: "follow",
    });
    const slidesLink = await createAccessLink(leaderPage, {
      label: "E2E slides",
      preset: "slides",
      rights: ["setSlide"],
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
    expect(slidesLink.rights).toEqual(["setSlide"]);
    await expect(
      follower.getByRole("button", { name: "Next slide" }),
    ).toHaveCount(0);
    await expect(
      slideController.getByRole("button", { name: "Next slide" }),
    ).toHaveCount(0);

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
    ).toHaveCount(0);
    const followerSection = follower
      .locator(".session-song .song-section[role='button']")
      .nth(1);
    const followerSectionId = await followerSection.getAttribute("id");
    await followerSection.locator(".song-line").first().click();
    await expect(
      follower.locator(".session-song .song-section[aria-current='true']"),
    ).toHaveAttribute("id", followerSectionId ?? "");

    await leaderPage.getByRole("tab", { name: "Share", exact: true }).click();
    const viewerLink = await createAccessLink(leaderPage, {
      label: "E2E view only",
      preset: "custom",
      rights: ["view"],
    });
    const coLeaderLink = await createAccessLink(leaderPage, {
      label: "E2E session admin created by another device",
      preset: "custom",
      rights: ["admin"],
    });
    const viewerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(viewerContext);
    const viewerPage = await joinSession(
      viewerContext,
      server,
      viewerLink.secret,
      "Viewer",
      { baseUrl: restrictedBaseUrl },
    );
    await openSessionPanel(viewerPage);
    await expect(
      viewerPage.getByRole("tab", { name: "Share", exact: true }),
    ).toHaveCount(0);
    await viewerPage.goto(
      `${restrictedBaseUrl}/devices?scope=session:${encodeURIComponent(roomId)}`,
    );
    await expect(
      viewerPage.getByRole("button", {
        name: "Create access link",
        exact: true,
      }),
    ).toHaveCount(0);

    const adminContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(adminContext);
    const sessionAdminPage = await joinSession(
      adminContext,
      server,
      coLeaderLink.secret,
      "Session admin",
      { baseUrl: restrictedBaseUrl },
    );
    await sessionAdminPage.goto(
      `${restrictedBaseUrl}/devices?scope=session:${encodeURIComponent(roomId)}`,
    );
    const viewerCard = sessionAdminPage
      .locator("li")
      .filter({ hasText: "E2E view only" });
    const coLeaderCard = sessionAdminPage
      .locator("li")
      .filter({ hasText: "E2E session admin created by another device" });
    await expect(viewerCard).toBeVisible();
    await expect(coLeaderCard).toBeVisible();
    await expect(
      coLeaderCard.getByRole("button", { name: "Revoke link" }),
    ).toBeVisible();
    const ownLink = await createAccessLink(sessionAdminPage, {
      label: "E2E session-admin own link",
      preset: "custom",
      rights: ["view"],
    });
    const ownRedeemerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: desktopViewport,
    });
    contexts.push(ownRedeemerContext);
    const ownRedeemer = await joinSession(
      ownRedeemerContext,
      server,
      ownLink.secret,
      "Own-link redeemer",
      { baseUrl: restrictedBaseUrl },
    );
    const ownCard = sessionAdminPage.locator("li").filter({
      hasText: ownLink.label,
    });
    await ownCard.getByRole("button", { name: "Revoke link" }).click();
    const revokeDialog = sessionAdminPage.getByRole("dialog", {
      name: "Revoke link",
    });
    await expect(
      revokeDialog.getByText(/does not remove access already granted/i),
    ).toBeVisible();
    const [revokeResponse] = await Promise.all([
      sessionAdminPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.startsWith("/api/auth/links/") &&
          response.request().method() === "DELETE",
      ),
      revokeDialog.getByRole("button", { name: "Revoke", exact: true }).click(),
    ]);
    expect([200, 204]).toContain(revokeResponse.status());
    await expect(ownCard).toHaveCount(0);
    await expect(viewerCard).toBeVisible();
    await expect(coLeaderCard).toBeVisible();
    await expect(ownRedeemer).toHaveURL(/\/session\//);
    await expect(
      ownRedeemer.getByRole("button", { name: "Next slide" }),
    ).toHaveCount(0);

    await closeSessionPanel(leaderPage);
  } finally {
    await closeContexts(contexts);
  }
});

test("revoking a session link preserves already-granted access", async ({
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

    await revokeAccessLink(leaderPage, "E2E revoked session");
    await expect(revokedPage).toHaveURL(/\/session\//);
    await expect(
      revokedPage.locator(".session-song .song-line").first(),
    ).toBeVisible();
    expect(
      await revokedPage.evaluate(
        (room) => localStorage.getItem(`musicociel.session.${room}`),
        roomId,
      ),
    ).not.toBeNull();

    await revokedPage.reload();
    await expect(
      revokedPage.locator(".session-song .song-line").first(),
    ).toBeVisible();
  } finally {
    await closeContexts(contexts);
  }
});
