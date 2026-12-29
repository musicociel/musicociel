import { expect, test } from "./fixtures.js";
import {
  appPath,
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  openSessionPanel,
  startSession,
} from "./helpers.js";

test("setlist replaces current session, stages additions from search/song page, and plays songs in-place", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await startSession(page, server, "Session replaced by setlist");
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e"));
  await expect(
    page.getByRole("button", { name: /^Back to session:/u }),
  ).toBeVisible();

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();

  // Navigate to a song page: header button now points to the setlist (replacing the session)
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/be-thou-my-vision.cho"),
  );
  const setlistBackButton = page.getByRole("button", {
    name: /^Back to setlist:/u,
  });
  await expect(setlistBackButton).toBeVisible();

  // Quick-add from song page stages into an unsaved draft
  await page.getByRole("button", { name: "Add to setlist" }).click();
  await setlistBackButton.click();

  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  const saveButton = page.getByRole("button", { name: "Save", exact: true });
  await expect(saveButton).toBeEnabled();

  // Clicking a song opens it in-place inside the setlist viewer with prev/next + Back to list
  await page
    .locator("[data-setlist-entry]")
    .first()
    .locator("button")
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Back to list" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Next song", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to list" }).first().click();
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
});

test("song titles open the source song from setlists and sessions", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await page
    .locator("[data-setlist-entry]")
    .first()
    .locator("button")
    .first()
    .click();
  const setlistTitleLink = page
    .locator("header")
    .getByRole("link", { name: "Amazing Grace", exact: true });
  await expect(setlistTitleLink).toBeVisible();
  await setlistTitleLink.click();
  await expect
    .poll(() => appPath(page.url()))
    .toBe("/lib/e2e/song/amazing-grace.cho");
  await expect(
    page
      .locator("header.song-topbar")
      .getByRole("link", { name: "Amazing Grace", exact: true }),
  ).toHaveCount(0);

  await startSession(page, server, "Open source song");
  const sessionTitleLink = page
    .locator("header.session-topbar")
    .getByRole("link", { name: "Amazing Grace", exact: true });
  await expect(sessionTitleLink).toBeVisible();
  await sessionTitleLink.click();
  await expect
    .poll(() => appPath(page.url()))
    .toBe("/lib/e2e/song/amazing-grace.cho");
});

test("inline songs are visibly marked and editable in place in setlists and sessions, and sessions can save as setlist", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();

  // Add an inline song in the setlist
  await page.getByRole("button", { name: "Add inline song" }).click();
  await expect(page).toHaveURL(/e2e\.setlist\.musicociel\/entry\/new/u);
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Custom Benediction");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Custom Benediction}\n{key: G}\n[G]Grace and peace");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/e2e\.setlist\.musicociel$/u);

  const inlineRow = page
    .locator('[data-inline="true"]')
    .filter({ hasText: "Custom Benediction" });
  await expect(inlineRow).toBeVisible();
  await expect(inlineRow).toContainText("Inline");

  // Save the setlist and start a session from it, then Save as setlist
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();

  await startSession(page, server, "Parity live session");
  await openSessionPanel(page);
  await page.getByRole("button", { name: "Add inline song" }).click();
  await expect(page).toHaveURL(/\/session\/[^/]+\/edit\/new/u);
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Session Inline Song");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Session Inline Song}\n[C]Hello live");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).not.toHaveURL(/\/edit\//u);

  if (
    !(await page
      .getByRole("button", { name: "Save as setlist" })
      .isVisible()
      .catch(() => false))
  ) {
    await openSessionPanel(page);
  }

  const sessionInlineRow = page
    .locator('[data-inline="true"]')
    .filter({ hasText: "Session Inline Song" });
  await expect(sessionInlineRow).toBeVisible();

  await page.getByRole("button", { name: "Save as setlist" }).click();
  const saveAsDialog = page.getByRole("dialog", {
    name: "Save plan as setlist",
  });
  await expect(saveAsDialog).toBeVisible();
  await saveAsDialog
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Saved From Session");
  await saveAsDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(saveAsDialog).toHaveCount(0);
});
