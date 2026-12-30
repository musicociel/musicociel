import { expect, test } from "./fixtures.js";
import {
  addSongToSessionPlan,
  answerConfirmDialog,
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  openMoreMenu,
  openSessionPanel,
  openSessionActivity,
  startSession,
} from "./helpers.js";

const setlistRoute = "/lib/e2e/setlist/e2e.setlist.musicociel";

test("setlist inline songs are edited on their own page with history navigation", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await gotoApp(page, appUrl(server.localUrl, setlistRoute));
  const rows = page.locator(".plan-row");
  await expect(rows.first()).toBeVisible();

  await rows
    .first()
    .getByRole("button", { name: "Convert to inline song", exact: true })
    .click();
  await expect(rows.first()).toHaveAttribute("data-inline", "true");

  const edit = rows
    .first()
    .getByRole("button", { name: "Edit inline song", exact: true });
  await edit.click();
  await expect(page).toHaveURL(/\/entry\/[^/]+$/u);
  await expect(
    page.getByRole("textbox", { name: "Source", exact: true }),
  ).toHaveValue(/Amazing/u);
  await page.goBack();
  await expect(page).toHaveURL(/e2e\.setlist\.musicociel$/u);
  await expect(rows.first()).toHaveAttribute("data-inline", "true");

  await edit.click();
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Changed title");
  await page.goBack();
  await answerConfirmDialog(page, "Unsaved changes", "Discard changes");
  await expect(page).toHaveURL(/e2e\.setlist\.musicociel$/u);
  await expect(rows.first()).not.toContainText("Changed title");

  await edit.click();
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Changed title");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/e2e\.setlist\.musicociel$/u);
  await expect(rows.first()).toContainText("Changed title");
});

test("session song list, manage page and inline conversion", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  const room = await startSession(page, server, "Full pages");
  const title = page.locator(".session-topbar h1");
  const panel = page.getByRole("dialog", { name: "Session", exact: true });
  const rows = panel.locator(".plan-row");

  await openSessionPanel(page);
  const second = rows.nth(1);
  const secondTitle = (
    await second.locator("button span.truncate").first().innerText()
  ).trim();
  await second.locator("button").first().click();
  await expect(panel).toHaveCount(0);
  await expect(title).toHaveText(secondTitle);

  const referencedMenu = await openMoreMenu(page);
  await referencedMenu
    .getByRole("button", { name: "Edit song", exact: true })
    .click();
  await expect(page).toHaveURL(/\/lib\/e2e\/edit\/be-thou-my-vision\.cho$/u);
  await gotoApp(page, appUrl(server.localUrl, `/session/${room}`));

  await openSessionActivity(page);
  await expect(page).toHaveURL(new RegExp(`/session/${room}/manage$`, "u"));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/session/${room}$`, "u"));

  await openSessionPanel(page);
  await rows
    .first()
    .getByRole("button", { name: "Convert to inline song", exact: true })
    .click();
  await expect(rows.first()).toHaveAttribute("data-inline", "true");
  await rows.first().locator("button").first().click();
  await expect(panel).toHaveCount(0);
  const inlineMenu = await openMoreMenu(page);
  await inlineMenu
    .getByRole("button", { name: "Edit song", exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/session/${room}/edit/amazing$`, "u"),
  );
  await expect(
    page.getByRole("textbox", { name: "Source", exact: true }),
  ).toBeVisible();

  await gotoApp(page, appUrl(server.localUrl, "/lib/local:library/edit/new"));
  await page.getByLabel("File path", { exact: true }).fill("private.cho");
  await page.locator("textarea").fill("{title: Private Song}\n[C]Only here");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/song\/private\.cho/u);

  await gotoApp(page, appUrl(server.localUrl, `/session/${room}`));
  await addSongToSessionPlan(page, "Private Song");
  await openSessionPanel(page);
  await expect(rows.filter({ hasText: "Private Song" })).toHaveAttribute(
    "data-inline",
    "true",
  );
});
