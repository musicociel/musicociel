import { expect, test } from "./fixtures.js";
import {
  appPath,
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  openMoreMenu,
  openSessionPanel,
  setPseudo,
  startSession,
  answerConfirmDialog,
} from "./helpers.js";

test("shows the only available session type in the new session dialog", async ({
  page,
  anonymousServer,
}) => {
  await gotoApp(page, anonymousServer.localUrl);
  await page.getByRole("button", { name: "New session", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  const sessionType = dialog.getByRole("group", {
    name: "Session type",
    exact: true,
  });
  await expect(sessionType).toBeVisible();
  await expect(
    sessionType.getByRole("button", { name: "Local session", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    sessionType.getByRole("button", { name: "Remote session", exact: true }),
  ).toHaveCount(0);
});

test("drives a local projector over BroadcastChannel, persists across operator close, and ends cleanly", async ({
  context,
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);

  // Start a local session from the home page's shared New session dialog.
  await page.getByRole("button", { name: "New session" }).click();
  const nameDialog = page.getByRole("dialog", { name: "New session" });
  await nameDialog
    .getByRole("button", { name: "Local session", exact: true })
    .click();
  await nameDialog.getByLabel("Session name").fill("Sunday rehearsal");
  await nameDialog.getByRole("button", { name: "Create session" }).click();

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

  // Close the operator tab and trigger visibilitychange + online on the projector:
  // the projector must stay active and never mark the local session as ended.
  await page.close();
  await projector.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
  });
  await expect(projector.locator(".projector-screen")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect(
    projector.locator(".projector-screen .song-line").first(),
  ).toContainText(/Amazing/iu);
  await expect(projector.getByText(/ended/iu)).toHaveCount(0);
  await expect(projector.locator('[aria-label="Disconnected"]')).toHaveCount(0);

  // Verify the DAW page has the consistent title bar (logo, search, current-session button).
  const reopened = await context.newPage();
  await gotoApp(
    reopened,
    `${server.localUrl}/#/lib/main/daw/amazing-grace.cho`,
  );
  await expect(
    reopened.getByRole("link", { name: "Musicociel" }),
  ).toBeVisible();
  await expect(
    reopened.getByRole("button", { name: "Search", exact: true }),
  ).toBeVisible();
  await expect(
    reopened.getByRole("button", { name: /Back to /u }),
  ).toBeVisible();

  // Verify a song page in the browser-local library can be added to the active local session.
  await gotoApp(reopened, `${server.localUrl}/#/lib/local:library/edit/new`);
  await reopened
    .getByLabel("File path", { exact: true })
    .fill("local-song.cho");
  await reopened
    .locator("textarea")
    .fill("{title: Local Song}\n[C]Local lyrics");
  await reopened.getByRole("button", { name: "Save", exact: true }).click();
  await expect(reopened).toHaveURL(
    /\/lib\/local(:|%3A)library\/song\/local-song\.cho/u,
  );
  const addFromSongPage = reopened.getByRole("button", {
    name: "Add to plan",
    exact: true,
  });
  await expect(addFromSongPage).toBeEnabled();
  await addFromSongPage.click();
  await expect(reopened).toHaveURL(
    new RegExp(roomId.replace(":", "(:|%3A)"), "u"),
  );

  // Rejoin the persisted local session from the home page's unified Live sessions section.
  await gotoApp(reopened, server.localUrl);
  const liveSessions = reopened.locator(
    'section[aria-labelledby="live-sessions-heading"]',
  );
  await expect(liveSessions).toBeVisible();
  await expect(liveSessions.getByText("Local", { exact: true })).toBeVisible();
  await liveSessions
    .locator(`a[href*="${roomId}"], a[href*="${encodeURIComponent(roomId)}"]`)
    .first()
    .click();
  await expect(reopened).toHaveURL(
    new RegExp(roomId.replace(":", "(:|%3A)"), "u"),
  );

  // Explicitly end the local session and verify the projector sees it ended.
  await openSessionPanel(reopened);
  await reopened
    .getByRole("button", { name: "End session", exact: true })
    .click();
  await answerConfirmDialog(reopened, "End session", "End session");
  await expect(projector.getByText(/ended/iu)).toBeVisible();
});

test("offers remote sessions from a local setlist and copies its songs inline", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);

  await gotoApp(page, appUrl(server.localUrl, "/lib/local:library/edit/new"));
  await page
    .getByRole("textbox", { name: "File path" })
    .fill("remote-choice-song.cho");
  await page
    .getByRole("textbox", { name: "Source" })
    .fill("{title: Remote Choice Song}\n[C]Copied from the local library");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Remote Choice Song" }),
  ).toBeVisible();

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/local:library/setlist/new"),
  );
  await page
    .getByRole("textbox", { name: "File path" })
    .fill("remote-choice.musicociel");
  await page.getByRole("button", { name: "Add song", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("searchbox").fill("Remote Choice");
  const addToPlan = search
    .locator("li")
    .filter({ hasText: "Remote Choice Song" })
    .getByRole("button", { name: "Add to plan" });
  await expect(addToPlan).toBeVisible();
  await addToPlan.click();
  await expect(search).toHaveCount(0);
  await expect(page.locator("[data-setlist-entry]")).toContainText(
    "Remote Choice Song",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/remote-choice\.musicociel/u);

  await page.getByRole("button", { name: "Start session" }).click();
  const localDialog = page.getByRole("dialog", { name: "New session" });
  await localDialog
    .getByRole("button", { name: "Local session", exact: true })
    .click();
  await localDialog.getByRole("button", { name: "Create session" }).click();
  await expect(page).toHaveURL(/\/session\/local(:|%3A)[0-9a-f]+/u);
  const localMenu = await openMoreMenu(page);
  await localMenu
    .getByRole("button", { name: "Edit song", exact: true })
    .click();
  await expect(page).toHaveURL(
    /\/lib\/local:library\/edit\/remote-choice-song\.cho$/u,
  );

  await gotoApp(
    page,
    appUrl(
      server.localUrl,
      "/lib/local:library/setlist/remote-choice.musicociel",
    ),
  );
  await page.getByRole("button", { name: "Start session" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Remote session", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    dialog.getByText(/Songs from this local setlist will be copied/u),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Create session" }).click();

  await setPseudo(page, "Remote choice leader");
  await expect(page.locator("body")).toContainText("Remote Choice Song");
  expect(appPath(page.url())).toMatch(/^\/session\/(?!local)/u);
  expect(appPath(page.url())).not.toBe("/session/new");

  await openSessionPanel(page);
  await expect(
    page
      .locator('[data-inline="true"]')
      .filter({ hasText: "Remote Choice Song" }),
  ).toBeVisible();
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
