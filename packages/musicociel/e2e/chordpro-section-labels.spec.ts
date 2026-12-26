import { appUrl, gotoApp } from "./helpers.js";
import { expect, test } from "./fixtures.js";

test("continued comment labels render as section headings", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/comment-continuations.cho"),
  );
  await expect(page.locator(".song-section h2")).toHaveText([
    "Verse",
    "Middle note",
    "Final note",
  ]);
});

test("unlabeled paragraphs do not render generated headings", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/unlabeled-paragraph.cho"),
  );
  await expect(page.locator(".song-section h2")).toHaveCount(0);
  await expect(
    page.getByText("This section has no generated heading.", { exact: true }),
  ).toBeVisible();
});
