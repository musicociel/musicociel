import { expect, test } from "./fixtures.js";
import {
  appUrl,
  startSession,
  waitForCurrentSong,
  gotoApp,
  expectAppUrl,
  openMoreMenu,
} from "./helpers.js";

test("OpenSong library, song, editor, session, and projector use the shared reader", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  const input = search.getByRole("searchbox", { name: /Search songs/u });
  await input.fill("Rina Vale");
  const result = search.locator("li").filter({ hasText: "Lantern Way" });
  await expect(result).toBeVisible();
  await expect(result).toContainText("Rina Vale");
  await input.fill("harbor keeps a gentle light");
  await expect(result).toBeVisible();
  await result.getByRole("link").click();

  await expect(
    page.getByRole("heading", { name: "Lantern Way", exact: true }),
  ).toBeVisible();
  const chord = (name: string) =>
    page
      .locator(".chord-symbol")
      .filter({ hasText: new RegExp(`^${name}$`, "u") });
  await expect(chord("G").first()).toBeVisible();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  const key = page.getByRole("combobox", { name: "Key", exact: true });
  await key.selectOption("2");
  await expect(chord("A").first()).toBeVisible();

  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/opensong.xml"));
  const source = page.getByRole("textbox", { name: "Source" });
  await expect(source).toHaveValue(/At dawn we lift the lantern high/u);
  await source.fill(
    (await source.inputValue()).replace(
      "At dawn we lift the lantern high",
      "At dusk we raise the quiet lantern",
    ),
  );
  const preview = page.locator("article");
  await expect(preview).toContainText("At dusk");
  await expect(preview).toContainText("quiet lantern");
  await expect(preview).not.toContainText("At dawn");

  await page.getByRole("button", { name: /Save/u }).click();
  await expectAppUrl(page, /\/song\/opensong\.xml$/u);
  const roomId = await startSession(page, server, "OpenSong session");
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const sessionSearch = page.getByRole("dialog", { name: "Search" });
  await sessionSearch
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Lantern Way");
  const sessionResult = sessionSearch
    .locator("li")
    .filter({ hasText: "Lantern Way" });
  await expect(sessionResult).toBeVisible();
  await sessionResult
    .getByRole("button", { name: "Add and make current" })
    .click();
  await expectAppUrl(page, new RegExp(`/session/${roomId}$`, "u"));
  await waitForCurrentSong(page, "Lantern Way");

  const projector = await page.context().newPage();
  await gotoApp(
    projector,
    appUrl(server.localUrl, "/projector", { room: roomId }),
  );
  await expect(
    projector.locator(".projector-screen").filter({ hasText: "At dusk" }),
  ).toBeVisible();

  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/opensong.xml"));
  const invalidSource = page.getByRole("textbox", { name: "Source" });
  await expect(invalidSource).toHaveValue(
    /At dusk we raise the quiet lantern/u,
  );
  await invalidSource.fill("<song><lyrics>unfinished");
  await expect(invalidSource).toHaveValue("<song><lyrics>unfinished");
  const save = page.getByRole("button", { name: /Save/u });
  await expect(save).toBeEnabled();
  const writeRequest = page.waitForRequest(
    (request) =>
      request.method() === "PUT" && request.url().endsWith("/opensong.xml"),
  );
  await save.click();
  const response = await (await writeRequest).response();
  expect(response?.ok()).toBe(true);
  await expectAppUrl(page, /\/song\/opensong\.xml$/u);
  await expect(page.getByRole("alert")).toBeVisible();
  const settings = page.locator("#song-settings");
  if (!(await settings.isVisible()))
    await page
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
  await expect(settings).toBeVisible();
  const menu = await openMoreMenu(page);
  await menu.getByRole("button", { name: "Edit song", exact: true }).click();
  await expectAppUrl(page, /\/lib\/e2e\/edit\/opensong\.xml$/u);
});
