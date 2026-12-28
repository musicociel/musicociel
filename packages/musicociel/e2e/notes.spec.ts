import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  startSession,
} from "./helpers.js";

const songRoute = "/lib/e2e/song/amazing-grace.cho";
const firstLine = /how .*sweet/u;

async function addNote(page: Page, text: string, library?: string) {
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".song-line").filter({ hasText: firstLine }).click();
  const dialog = page.getByRole("dialog", { name: "Add note" });
  await dialog.getByRole("textbox", { name: "Text" }).fill(text);
  if (library)
    await dialog
      .getByRole("combobox", { name: "Save in" })
      .selectOption(library);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
}

test("personal and group notes are added, toggled and kept on a song", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await gotoApp(page, appUrl(server.localUrl, songRoute));
  await addNote(page, "Breathe here");
  await addNote(page, "All together", "e2e");

  const mine = page.locator(".line-note", { hasText: "Breathe here" });
  const group = page.locator(".line-note", { hasText: "All together" });
  await expect(mine).toHaveAttribute("data-layer", "personal");
  await expect(group).toHaveAttribute("data-layer", "group");

  await page.reload();
  await expect(mine).toBeVisible();
  await expect(group).toBeVisible();
  await expect(page.getByTestId("notes-count")).toHaveText("2");

  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByRole("checkbox", { name: "My notes" }).uncheck();
  await expect(mine).toHaveCount(0);
  await expect(group).toBeVisible();
  await page.getByRole("checkbox", { name: "Comment" }).uncheck();
  await expect(group).toHaveCount(0);
  await page.getByRole("checkbox", { name: "My notes" }).check();
  await page.getByRole("checkbox", { name: "Comment" }).check();
  await page.keyboard.press("Escape");

  await mine.click();
  const dialog = page.getByRole("dialog", { name: "Edit note" });
  await dialog.getByRole("textbox", { name: "Text" }).fill("Breathe twice");
  await dialog.getByRole("button", { name: "Save" }).click();
  const edited = page.locator(".line-note", { hasText: "Breathe twice" });
  await expect(edited).toBeVisible();

  await edited.click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(edited).toHaveCount(0);
  await expect(page.getByTestId("notes-count")).toHaveText("1");
});

test("chord notes show on the chosen word and follow the transposition", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await gotoApp(page, appUrl(server.localUrl, songRoute));
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".song-line").filter({ hasText: firstLine }).click();
  const dialog = page.getByRole("dialog", { name: "Add note" });
  await dialog.getByRole("combobox", { name: "Type" }).selectOption("chord");
  await dialog.getByRole("textbox", { name: "Chord" }).fill("Em7");
  await dialog
    .getByRole("combobox", { name: "Apply to" })
    .selectOption({ label: "sound" });
  await dialog.getByRole("button", { name: "Save" }).click();

  const added = page.locator(".annotation-chord");
  await expect(added).toHaveText("Em7");

  // The key of the shared song changes: the note is transposed with it.
  const file = `${server.localUrl}/api/libraries/e2e/files/amazing-grace.cho`;
  const source = await (await page.request.get(file)).text();
  const transposed = source
    .replace("{key: G}", "{key: A}")
    .replace(/\[G\]/gu, "[A]");
  expect((await page.request.put(file, { data: transposed })).ok()).toBe(true);
  await page.reload();
  await expect(added).toHaveText("F#m7");
});

test("notes show in setlists and sessions, for inline songs too", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  const setlist = `format: musicociel/1
type: setlist
title: Notes setlist
entries:
  - id: amazing
    extends: amazing-grace.cho
  - id: inline-song
    title: Inline song
    leadsheet:
      type: chordpro
      content: |
        {title: Inline song}
        [C]how very sweet it is
`;
  await gotoApp(page, appUrl(server.localUrl, songRoute));
  expect(
    (
      await page.request.put(
        `${server.localUrl}/api/libraries/e2e/files/notes.setlist.musicociel`,
        { data: setlist },
      )
    ).ok(),
  ).toBe(true);
  await addNote(page, "From the song page");

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/notes.setlist.musicociel"),
  );
  const rows = page.locator("[data-setlist-entry]");
  await rows.first().locator("button").first().click();
  await expect(page.locator(".line-note")).toHaveText("From the song page");
  await page.getByRole("button", { name: "Next song", exact: true }).click();
  await expect(page.locator(".line-note")).toHaveCount(0);
  await addNote(page, "Only inline");
  await expect(page.locator(".line-note")).toHaveText("Only inline");

  await startSession(
    page,
    server,
    "Notes session",
    server.localUrl,
    "notes.setlist.musicociel",
  );
  await expect(page.locator(".line-note")).toHaveText("From the song page");
  await page.getByRole("button", { name: "Next song", exact: true }).click();
  await expect(page.locator(".line-note")).toHaveText("Only inline");
});
