import { expect, test } from "./fixtures.js";
import { startSession, waitForCurrentSong } from "./helpers.js";

test("OpenSong library, song, editor, session, and projector use the shared reader", async ({
  page,
  server,
}) => {
  await page.goto(server.localUrl);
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
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const key = page.getByRole("combobox", { name: "Key", exact: true });
  await key.selectOption("2");
  await expect(chord("A").first()).toBeVisible();

  await page.goto(`${server.localUrl}/lib/e2e/edit/opensong.xml`);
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

  const roomId = await startSession(page, server, "OpenSong session");
  await page.goto(server.localUrl);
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
  await expect(
    page.getByRole("status").filter({ hasText: "Added to" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Back to session:/u }).click();
  await waitForCurrentSong(page, "Lantern Way");

  const projector = await page.context().newPage();
  await projector.goto(
    `${server.localUrl}/projector?room=${encodeURIComponent(roomId)}`,
  );
  await expect(
    projector.locator(".projector-screen").filter({ hasText: "At dawn" }),
  ).toBeVisible();

  await page.goto(`${server.localUrl}/lib/e2e/edit/opensong.xml`);
  const invalidSource = page.getByRole("textbox", { name: "Source" });
  await expect(invalidSource).toHaveValue(/At dawn we lift the lantern high/u);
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
  await expect(page).toHaveURL(/\/song\/opensong\.xml$/u);
  await expect(page.getByRole("alert")).toBeVisible();
  const settings = page.locator("#song-settings");
  if (!(await settings.isVisible()))
    await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(settings).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Edit", exact: true }),
  ).toHaveAttribute("href", /\/lib\/e2e\/edit\/opensong\.xml$/u);
});
