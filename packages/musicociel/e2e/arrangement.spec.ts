import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type E2EServer } from "./fixtures.js";
import { appUrl, gotoApp, waitForAppUrl } from "./helpers.js";

const GOSPEL = [
  "format: musicociel/1",
  "extends: grace-base.musicociel",
  'title: "Amazing Grace (gospel)"',
  "",
].join("\n");

const BASE = [
  "format: musicociel/1",
  "extends: amazing-grace.cho",
  "tracks:",
  "  - id: piano",
  "    name: Piano",
  "    file: audio/piano.opus",
  "",
].join("\n");

const ARRANGEMENT_SETLIST = [
  "format: musicociel/1",
  "type: setlist",
  "title: Arrangement setlist",
  "entries:",
  "  - id: gospel",
  "    extends: gospel.musicociel",
  "",
].join("\n");

async function seedArrangements(server: E2EServer) {
  const libraryPath = join(server.dataDir, "..", "library");
  await writeFile(join(libraryPath, "gospel.musicociel"), GOSPEL);
  await writeFile(join(libraryPath, "grace-base.musicociel"), BASE);
  await writeFile(
    join(libraryPath, "arrangements.musicociel"),
    ARRANGEMENT_SETLIST,
  );
  await writeFile(
    join(libraryPath, "broken.musicociel"),
    "format: musicociel/1\nextends: missing-leaf.cho\ntitle: Broken Arrangement\n",
  );
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Musicociel E2E",
    GIT_AUTHOR_EMAIL: "e2e@musicociel.invalid",
    GIT_COMMITTER_NAME: "Musicociel E2E",
    GIT_COMMITTER_EMAIL: "e2e@musicociel.invalid",
  };
  execFileSync("git", ["add", "--all"], { cwd: libraryPath, env });
  execFileSync("git", ["commit", "--quiet", "-m", "arrangement fixtures"], {
    cwd: libraryPath,
    env,
  });
}

test.beforeEach(async ({ server }) => {
  await seedArrangements(server);
});

test("opens a song arrangement through the song route with its own title", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/gospel.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "Amazing Grace (gospel)" }),
  ).toBeVisible();
  await expect(page.locator("article")).toContainText("sweet");
});

test("redirects the setlist route to the song view for arrangements", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/gospel.musicociel"),
  );
  await waitForAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/gospel.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "Amazing Grace (gospel)" }),
  ).toBeVisible();
});

test("opens arrangements from the library browser file list", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e"));
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "gospel.musicociel" }).click();
  await waitForAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/gospel.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "Amazing Grace (gospel)" }),
  ).toBeVisible();
  // Setlists keep opening in the setlist view.
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e"));
  await main.getByRole("link", { name: "arrangements.musicociel" }).click();
  await waitForAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/arrangements.musicociel"),
  );
});

test("resolves arrangement references in setlist entries", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/arrangements.musicociel"),
  );
  const main = page.getByRole("main");
  await expect(main.getByText("Amazing Grace (gospel)")).toBeVisible();
  await main.getByText("Amazing Grace (gospel)").click();
  await expect(page.locator("article")).toContainText("sweet");
});

test("shows titled arrangements as independent global search entries", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.localUrl, "/"));
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search" });
  await dialog.getByRole("searchbox", { name: /Search songs/u }).fill("gospel");
  await expect(
    dialog.locator("li").filter({ hasText: "Amazing Grace (gospel)" }),
  ).toBeVisible({ timeout: 20_000 });
  await dialog
    .locator("li")
    .filter({ hasText: "Amazing Grace (gospel)" })
    .click();
  await waitForAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/gospel.musicociel"),
  );
});

test("shows a clear banner for broken arrangements without a generic error", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/broken.musicociel"),
  );
  await expect(page.getByText(/needs “missing-leaf\.cho”/u)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Broken Arrangement" }),
  ).toBeVisible();
  // No redundant generic error pill next to the explanatory banner.
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
});
