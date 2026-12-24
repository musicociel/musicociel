import { expect, test } from "./fixtures.js";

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
