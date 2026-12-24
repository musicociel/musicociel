import { expect, test } from "./fixtures.js";

test("continued comment labels render as section headings", async ({
  page,
  server,
}) => {
  await page.goto(`${server.localUrl}/lib/e2e/song/comment-continuations.cho`);
  await expect(page.locator(".song-section h2")).toHaveText([
    "Verse",
    "Middle note",
    "Final note",
  ]);
});
