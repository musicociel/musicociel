import { expect, test } from "./fixtures.js";
import {
  answerConfirmDialog,
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  openMoreMenu,
  openSessionPanel,
  setPseudo,
  waitForConnection,
} from "./helpers.js";

test("header menu closes on Escape and outside click, and keeps a dark theme on the account page", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  const more = page.getByRole("button", { name: "More", exact: true });
  const menu = await openMoreMenu(page);
  await expect(menu.getByRole("group", { name: "View" })).toBeVisible();
  await expect(
    menu.getByRole("button", { name: "Full screen", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();

  await openMoreMenu(page);
  await page.mouse.click(5, 400);
  await expect(menu).toHaveCount(0);

  await openMoreMenu(page);
  await menu.getByRole("combobox", { name: "Theme" }).selectOption("dark");
  await page.goto(`${server.localUrl}/auth/login`);
  await expect(page.locator("html")).toHaveClass(/dark/u);
  const card = page.locator("section").first();
  await expect(card).toBeVisible();
  await expect(card).not.toHaveCSS("background-color", "rgb(255, 255, 255)");

  await gotoApp(page, appUrl(server.localUrl, "/projector"));
  await page.locator(".projector-screen").waitFor();
  await page.mouse.move(100, 100);
  await page.getByRole("button", { name: "Full screen", exact: true }).click();
  await page.mouse.move(200, 200);
  await expect(
    page.getByRole("button", { name: "Exit full screen", exact: true }),
  ).toBeVisible();
});

test("names local and remote sessions started from a setlist", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  for (const [choice, name] of [
    ["Local session", "Kitchen practice"],
    ["Remote session", "Sunday service"],
  ] as const) {
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
    );
    await page
      .getByRole("button", { name: "Start session", exact: true })
      .click();
    await page.getByRole("button", { name: choice, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    const input = dialog.getByLabel("Session name");
    await expect(input).toHaveValue("E2E setlist");
    await input.fill(name);
    await dialog.getByRole("button", { name: "Create session" }).click();
    if (choice === "Remote session") await setPseudo(page, "Name tester");
    await waitForConnection(page, true);
    const menu = await openMoreMenu(page);
    await expect(
      menu.getByRole("button", { name: "Edit song", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await openSessionPanel(page);
    await expect(page.getByText("Amazing Grace").first()).toBeVisible();

    await gotoApp(page, server.localUrl);
    await expect(
      page
        .locator('section[aria-labelledby="live-sessions-heading"]')
        .getByText(name),
    ).toBeVisible();
  }
});

test("shows keys in the configured chord style in search results", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await page.evaluate(() =>
    localStorage.setItem("musicociel.chordNames", "latin"),
  );
  await page.reload();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("searchbox").fill("Minor Key");
  await expect(
    search.getByText(/(Do|Ré|Mi|Fa|Sol|La|Si)[#♯♭b]?m/u),
  ).toBeVisible();
});

test("asks before discarding an unsaved draft and leaves once confirmed", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/edit/amazing-grace.cho"),
  );
  const source = page.getByRole("textbox", { name: "Source" });
  await expect(source).toHaveValue(/Amazing Grace/u);
  const original = await source.inputValue();
  await source.fill(`${original}\nDraft text`);

  await page.goBack();
  await answerConfirmDialog(page, "Unsaved changes", "Cancel");
  await expect(source).toHaveValue(`${original}\nDraft text`);

  await page.goBack();
  await answerConfirmDialog(page, "Unsaved changes", "Discard changes");
  await expect(source).toHaveCount(0);
  await expect(page).not.toHaveURL(/edit/u);
});

test("reports a blocked launched file and opens it with the file picker", async ({
  page,
  server,
}) => {
  await page.addInitScript(() => {
    const content = "{title: Picked Song}\n[C]La";
    const bytes = new TextEncoder().encode(content);
    const readable = {
      kind: "file",
      name: "picked.cho",
      async getFile() {
        return {
          name: "picked.cho",
          size: bytes.byteLength,
          lastModified: 1,
          async arrayBuffer() {
            return bytes.slice().buffer;
          },
        };
      },
    };
    const blocked = {
      kind: "file",
      name: "blocked.cho",
      async getFile() {
        throw new DOMException("blocked", "SecurityError");
      },
    };
    Object.defineProperty(window, "launchQueue", {
      configurable: true,
      value: {
        setConsumer(consumer: (params: { files: unknown[] }) => void) {
          consumer({ files: [blocked] });
        },
      },
    });
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      value: async () => [readable],
    });
  });
  await gotoApp(page, server.localUrl);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("The browser blocked access to this file");
  await alert.getByRole("button", { name: "Open file", exact: true }).click();
  await expect(page).toHaveURL(/picked\.cho/u);
  await expect(alert).toHaveCount(0);
});
