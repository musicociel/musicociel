import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  gotoApp,
  openSessionPanel,
  startSession,
} from "./helpers.js";

test("drives a local projector over BroadcastChannel, persists across operator close, and ends cleanly", async ({
  context,
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);

  await page.getByRole("button", { name: "Libraries", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Libraries" });
  await drawer
    .getByRole("link", { name: "Local session", exact: true })
    .click();

  await expect(page).toHaveURL(/\/session\/local(:|%3A)[0-9a-f]+/u);
  const sessionUrl = page.url();
  const roomId = decodeURIComponent(sessionUrl.split("/session/")[1]!);

  // Add a song to the local session via Global Search.
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const searchDialog = page.getByRole("dialog", { name: "Search" });
  await searchDialog.getByRole("searchbox").fill("Amazing");
  await searchDialog.getByRole("button", { name: /Add/u }).first().click();
  await expect(page.locator("body")).toContainText(/Amazing/iu);

  // Open projector via the session's "Open projector" button.
  await openSessionPanel(page);
  const projectorPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: /Open projector/u }).click();
  const projector = await projectorPromise;
  await projector.waitForLoadState("domcontentloaded");
  await expect(projector.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect(
    projector.locator(".projector-screen .song-line").first(),
  ).toContainText(/Amazing/iu);

  // Close the operator tab — projector must stay active with no disconnected notice!
  await page.close();
  await expect(
    projector.locator(".projector-screen .song-line").first(),
  ).toContainText(/Amazing/iu);
  await expect(projector.locator('[aria-label="Disconnected"]')).toHaveCount(0);

  // Rejoin the persisted local session from the home page.
  const reopened = await context.newPage();
  await gotoApp(reopened, server.localUrl);
  await reopened
    .getByRole("button", { name: "Libraries", exact: true })
    .click();
  const reopenedDrawer = reopened.getByRole("dialog", { name: "Libraries" });
  await reopenedDrawer
    .locator(`a[href*="${roomId}"], a[href*="${encodeURIComponent(roomId)}"]`)
    .first()
    .click();
  await expect(reopened).toHaveURL(
    new RegExp(roomId.replace(":", "(:|%3A)"), "u"),
  );

  // Explicitly end the local session and verify the projector sees it ended.
  reopened.once("dialog", (dialog) => dialog.accept());
  await openSessionPanel(reopened);
  await reopened
    .getByRole("button", { name: "End session", exact: true })
    .click();
  await expect(projector.getByText(/ended/iu)).toBeVisible();
});

test("mirrors remote session updates over BroadcastChannel when disconnected on the same device", async ({
  context,
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await startSession(page, server, "Offline mirror");
  await openSessionPanel(page);
  const projectorPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: /Open projector/u }).click();
  await page.keyboard.press("Escape");
  const projector = await projectorPromise;
  await projector.waitForLoadState("domcontentloaded");
  await expect(projector.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "true",
    { timeout: 15_000 },
  );
  await expect(
    projector.locator(".projector-screen .song-line").first(),
  ).toContainText("Amazing grace");

  // Go offline: operator with rights keeps driving the same-device projector.
  await context.setOffline(true);
  await expect(page.locator(".session-topbar")).toHaveAttribute(
    "data-connected",
    "false",
  );
  await expect(projector.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "false",
  );
  await page.getByRole("button", { name: /Select section Verse 2/u }).click();
  await expect(
    projector.locator(".projector-screen .song-line").first(),
  ).toContainText(/Twas grace/iu);

  // Reconnect: both tabs reconnect and stay on Verse 2.
  await context.setOffline(false);
  await expect(projector.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "true",
    { timeout: 15_000 },
  );
  await expect(
    projector.locator(".projector-screen .song-line").first(),
  ).toContainText(/Twas grace/iu);
});
