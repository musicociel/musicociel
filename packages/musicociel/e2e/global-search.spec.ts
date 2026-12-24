import { expect, test } from "./fixtures.js";
import { openSessionPanel, startSession } from "./helpers.js";

test("global search refreshes its cached song index when reopened", async ({
  page,
  server,
}) => {
  await page.goto(server.localUrl);
  const searchTrigger = page.getByRole("button", {
    name: "Search",
    exact: true,
  });
  await searchTrigger.click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Amazing Grace");
  await expect(
    search.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);

  const editor = await page.context().newPage();
  await editor.goto(`${server.localUrl}/lib/e2e/song/amazing-grace.cho`);
  await editor.getByRole("button", { name: "More", exact: true }).click();
  await editor.getByRole("button", { name: "Delete", exact: true }).click();
  const confirmation = editor.getByRole("dialog", { name: "Delete song" });
  await confirmation
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await editor.waitForURL((url) => url.pathname === "/");
  await editor.close();

  await searchTrigger.click();
  const refreshedSearch = page.getByRole("dialog", { name: "Search" });
  const input = refreshedSearch.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await input.fill("Amazing Grace");
  await expect(
    refreshedSearch.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toHaveCount(0);
});

test("global search preserves its query across navigation and reload until cleared", async ({
  page,
  server,
}) => {
  await page.goto(server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  const input = search.getByRole("searchbox", { name: /Search songs/u });
  await input.fill("Amazing Grace");
  await expect
    .poll(() =>
      page.evaluate(() =>
        sessionStorage.getItem("musicociel.globalSearch.query"),
      ),
    )
    .toBe("Amazing Grace");
  const result = search.locator("li").filter({ hasText: "Amazing Grace" });
  await expect(result).toBeVisible();
  await result.locator("a").click();
  await expect(page).toHaveURL(/\/lib\/e2e\/song\/amazing-grace\.cho$/u);
  await expect(
    page.getByRole("heading", { name: "Amazing Grace" }),
  ).toBeVisible();

  await page.keyboard.press("Control+k");
  const reopened = page.getByRole("dialog", { name: "Search" });
  const reopenedInput = reopened.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await expect(reopenedInput).toHaveValue("Amazing Grace");
  await expect(
    reopened.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();

  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const reloadedSearch = page.getByRole("dialog", { name: "Search" });
  const reloadedInput = reloadedSearch.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await expect(reloadedInput).toHaveValue("Amazing Grace");
  await expect(
    reloadedSearch.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();

  await reloadedInput.fill("");
  await expect
    .poll(() =>
      page.evaluate(() =>
        sessionStorage.getItem("musicociel.globalSearch.query"),
      ),
    )
    .toBeNull();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("dialog", { name: "Search" }).getByRole("searchbox", {
      name: /Search songs/u,
    }),
  ).toHaveValue("");
});

test("adds a home search result to the current live session", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Home search add");
  await page.goto(server.localUrl);
  const returnButton = page.getByRole("button", {
    name: /^Back to session:/u,
  });
  await expect(returnButton).toBeVisible();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Chord Style");
  const result = search.locator("li").filter({ hasText: "Chord Style" });
  await expect(result).toBeVisible();
  await result.getByRole("button", { name: "Add to plan" }).click();
  await expect(search).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Added to" }),
  ).toBeVisible();

  await returnButton.click();
  await expect(page).toHaveURL(/\/session\/[^/]+$/u);
  await openSessionPanel(page);
  await expect(
    page.locator(".plan-row").filter({ hasText: /Chord Style|chord-style/u }),
  ).toBeVisible();
});
