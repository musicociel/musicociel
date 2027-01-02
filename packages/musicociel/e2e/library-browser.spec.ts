import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { automaticLibrarySyncStorageKey } from "../src/client/lib/library-sync.js";
import { expect, test } from "./fixtures.js";
import { appPath, appUrl, gotoApp, phoneViewport } from "./helpers.js";

const binary = Buffer.from([0, 255, 128, 10, 13, 200]);

function row(page: Page, name: string) {
  return page.getByRole("main").getByRole("listitem").filter({ hasText: name });
}

async function action(page: Page, name: string, label: string) {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
  await row(page, name)
    .getByRole("button", { name: label, exact: true })
    .click();
}

async function dropFiles(page: Page, selector: string, names: string[]) {
  const dataTransfer = await page.evaluateHandle((fileNames) => {
    const transfer = new DataTransfer();
    for (const fileName of fileNames)
      transfer.items.add(new File(["dropped"], fileName));
    return transfer;
  }, names);
  await page.dispatchEvent(selector, "dragover", { dataTransfer });
  await page.dispatchEvent(selector, "drop", { dataTransfer });
}

async function dropFile(page: Page, selector: string, name: string) {
  await dropFiles(page, selector, [name]);
}

async function commitExternalLibraryChange(
  dataDir: string,
  path: string,
  contents: string,
) {
  const libraryPath = resolve(dataDir, "../library");
  await writeFile(resolve(libraryPath, path), contents);
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Musicociel E2E",
    GIT_AUTHOR_EMAIL: "e2e@musicociel.invalid",
    GIT_COMMITTER_NAME: "Musicociel E2E",
    GIT_COMMITTER_EMAIL: "e2e@musicociel.invalid",
  };
  execFileSync("git", ["add", "--", path], {
    cwd: libraryPath,
    env: gitEnv,
    stdio: "pipe",
  });
  execFileSync("git", ["commit", "--quiet", "-m", `Update ${path}`], {
    cwd: libraryPath,
    env: gitEnv,
    stdio: "pipe",
  });
}

async function exerciseBrowser(page: Page, rootUrl: string, library: string) {
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "New folder" }).click();
  const create = page.getByRole("dialog", { name: "New folder" });
  await create.getByLabel("Folder name").fill("edit");
  await create.getByRole("button", { name: "Create", exact: true }).click();
  // A folder named like a sibling route still opens in the browser.
  await main.getByRole("link", { name: "edit", exact: true }).click();
  await expect(main.getByText("This folder is empty.")).toBeVisible();

  await page.getByTestId("library-upload").setInputFiles({
    name: "C# #1.bin",
    mimeType: "application/octet-stream",
    buffer: binary,
  });
  await expect(row(page, "C# #1.bin")).toBeVisible();

  const downloading = page.waitForEvent("download");
  await main.getByRole("button", { name: "C# #1.bin", exact: true }).click();
  const download = await downloading;
  expect(await readFile(await download.path())).toEqual(binary);

  await dropFile(page, "main ul", "dropped.txt");
  await expect(row(page, "dropped.txt")).toBeVisible();

  await action(page, "dropped.txt", "Rename");
  const rename = page.getByRole("dialog", { name: "Rename" });
  await rename.getByLabel("New name").fill("C# #1.bin");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(rename.getByRole("alert")).toBeVisible();
  await rename.getByLabel("New name").fill("renamed.txt");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(row(page, "renamed.txt")).toBeVisible();
  await expect(row(page, "dropped.txt")).toHaveCount(0);

  await gotoApp(page, rootUrl);
  await action(page, "edit", "Rename");
  await rename.getByLabel("New name").fill("kept #2");
  await rename.getByRole("button", { name: "Rename" }).click();
  await main.getByRole("link", { name: "kept #2" }).click();
  await expect(row(page, "renamed.txt")).toBeVisible();
  await expect(row(page, "C# #1.bin")).toBeVisible();

  await action(page, "renamed.txt", "Delete");
  await page
    .getByRole("dialog", { name: "Delete" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(row(page, "renamed.txt")).toHaveCount(0);

  await gotoApp(page, rootUrl);
  await action(page, "kept #2", "Rename");
  await rename.getByLabel("New name").fill("songs kept");
  await rename.getByRole("button", { name: "Rename" }).click();
  await main.getByRole("link", { name: "songs kept" }).click();
  await main.getByRole("link", { name: "New song" }).click();
  await expect(page.getByLabel("File path")).toHaveValue("songs kept/");
  await page.getByLabel("File path").fill("songs kept/new-one");
  await page
    .getByRole("textbox", { name: "Source" })
    .fill("{title: Browser Song}\n\n[C]Made here\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/song\/songs%20kept\/new-one\.cho$/u);
  await expect(page.getByText("Made here").first()).toBeVisible();
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect
    .poll(() => decodeURIComponent(appPath(page.url())))
    .toBe(`/lib/${library}/songs kept`);

  await gotoApp(page, rootUrl);
  await action(page, "songs kept", "Delete");
  await page
    .getByRole("dialog", { name: "Delete" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(row(page, "songs kept")).toHaveCount(0);
}

test("library browsing uses indexed metadata and arrangement classification", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e"));
  const chordRow = row(page, "chord-style.cho");
  await expect(chordRow).toContainText("chord-style.cho");
  await expect(
    chordRow.getByText("Chord Style", { exact: true }),
  ).toBeVisible();
  await expect(chordRow.getByText(/Key\s+Bb/u)).toBeVisible();
  await expect(chordRow.getByTitle("Has lyrics")).toBeVisible();
  await expect(chordRow.getByTitle("Has guitar chords")).toBeVisible();
  await expect(chordRow.getByTitle("Has a score")).toHaveCount(0);

  const scoreRow = row(page, "instrumental.abc");
  await expect(scoreRow).toContainText("instrumental.abc");
  await expect(scoreRow.getByText("Instrumental Chords")).toBeVisible();
  await expect(scoreRow.getByText("E2E Ensemble")).toBeVisible();
  await expect(scoreRow.getByTitle("Has a score")).toBeVisible();
  await expect(scoreRow.getByTitle("Has lyrics")).toHaveCount(0);
  const browseMetadataBox = await scoreRow
    .locator(".min-w-0.truncate")
    .first()
    .boundingBox();
  const browseIconBox = await scoreRow
    .getByTitle("Has guitar chords")
    .boundingBox();
  const browseIconGap =
    browseIconBox!.x - (browseMetadataBox!.x + browseMetadataBox!.width);
  expect(browseIconGap).toBeGreaterThanOrEqual(0);
  expect(browseIconGap).toBeLessThan(24);
  expect(browseIconBox!.width).toBeGreaterThanOrEqual(13.5);

  const openSongRow = row(page, "opensong.xml");
  await expect(openSongRow).toContainText("Lantern Way");
  await expect(openSongRow).toContainText("Rina Vale");
  await expect(openSongRow.getByTitle("Has lyrics")).toBeVisible();
  await expect(openSongRow.getByTitle("Has guitar chords")).toBeVisible();
  await expect(openSongRow.locator("a").first()).toHaveAttribute(
    "href",
    /\/lib\/e2e\/song\/opensong\.xml$/u,
  );

  await page.getByTestId("library-upload").setInputFiles({
    name: "arrangement-demo.musicociel",
    mimeType: "text/plain",
    buffer: Buffer.from(
      [
        "format: musicociel/1",
        "type: arrangement",
        "leadsheet: chord-style.cho",
        "tracks: []",
        "",
      ].join("\n"),
    ),
  });
  const arrangementRow = row(page, "arrangement-demo.musicociel");
  await expect(arrangementRow).toContainText("Arrangement");
  await expect(arrangementRow).toContainText("chord-style.cho");
  const arrangementLink = arrangementRow.locator("a").first();
  await expect(arrangementLink).toHaveAttribute(
    "href",
    /\/lib\/e2e\/daw\/chord-style\.cho$/u,
  );
  await arrangementLink.click();
  await expect(page).toHaveURL(/\/lib\/e2e\/daw\/chord-style\.cho$/u);
});

test("home lists libraries and buttons without a song table", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await expect(page).toHaveTitle("Musicociel");
  await expect(
    page.getByRole("heading", { name: "Musicociel", exact: true }),
  ).toBeVisible();
  const main = page.getByRole("main");
  const libraries = main.getByRole("region", { name: "Libraries" });
  await expect(
    libraries.getByRole("link", { name: "e2e", exact: true }),
  ).toBeVisible();
  await expect(main.getByRole("table")).toHaveCount(0);
  await expect(
    libraries.getByRole("link", { name: "New song in e2e", exact: true }),
  ).toBeVisible();
  await expect(
    libraries.getByRole("link", { name: "New setlist in e2e", exact: true }),
  ).toBeVisible();
  await libraries
    .getByRole("button", { name: "Actions for e2e", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Git URL", exact: true }).click();
  const gitUrlDialog = page.getByRole("dialog", { name: "Git URL" });
  await expect(gitUrlDialog.getByLabel("Git URL", { exact: true })).toHaveValue(
    /\/git\/e2e$/u,
  );
  await gitUrlDialog
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(main.getByText("New session", { exact: true })).toBeVisible();
  await main.getByRole("button", { name: "New session", exact: true }).click();
  const newSession = page.getByRole("dialog", { name: "New session" });
  await expect(newSession.getByLabel("Session name")).toBeVisible();
  await newSession.getByRole("button", { name: "Cancel", exact: true }).click();
  await libraries.getByRole("link", { name: "e2e", exact: true }).click();
  await expect(
    main.getByRole("navigation", { name: "Folder path" }),
  ).toBeVisible();
});

test("library availability excludes search and automatic sync, and a library can sync alone", async ({
  page,
  server,
}) => {
  await page.addInitScript((storageKey) => {
    localStorage.removeItem(storageKey);
  }, automaticLibrarySyncStorageKey);
  await page.setViewportSize(phoneViewport);
  let publicationRequests = 0;
  let holdPublication = false;
  let releasePublication!: () => void;
  let publicationGate = Promise.resolve();
  await page.route("**/api/libraries/e2e/publication.json", async (route) => {
    publicationRequests += 1;
    if (holdPublication) await publicationGate;
    await route.continue();
  });
  await gotoApp(page, server.localUrl);

  const card = page.getByRole("region", { name: "e2e", exact: true });
  await expect(
    card.getByRole("link", { name: "e2e", exact: true }),
  ).toBeVisible();
  expect(publicationRequests).toBe(0);
  const automaticSync = page.getByRole("switch", {
    name: "Synchronize libraries automatically",
    exact: true,
  });
  await expect(automaticSync).toHaveAttribute("aria-checked", "false");
  const automaticPublication = page.waitForResponse(
    "**/api/libraries/e2e/publication.json",
  );
  await automaticSync.click();
  await automaticPublication;
  await expect(automaticSync).toHaveAttribute("aria-checked", "true");
  expect(publicationRequests).toBe(1);
  await automaticSync.click();
  await expect(automaticSync).toHaveAttribute("aria-checked", "false");
  const availability = card.getByRole("switch", {
    name: "Include e2e in search results",
    exact: true,
  });
  const openSyncItem = async () => {
    await card
      .getByRole("button", { name: "Actions for e2e", exact: true })
      .click();
    return card.getByRole("menuitem", {
      name: "Sync",
      exact: true,
    });
  };
  await expect(availability).toHaveAttribute("aria-checked", "true");
  await expect(availability).toHaveAttribute(
    "title",
    "Include e2e in search results",
  );
  await expect(
    card.getByText("Include e2e in search results", { exact: true }),
  ).toHaveCount(0);
  const syncOne = await openSyncItem();
  await expect(syncOne).toBeEnabled();

  holdPublication = true;
  publicationGate = new Promise<void>((resolve) => {
    releasePublication = resolve;
  });
  const specificPublication = page.waitForResponse(
    "**/api/libraries/e2e/publication.json",
  );
  const beforeSpecificSync = publicationRequests;
  await syncOne.click();
  const syncing = card.getByText("Syncing", { exact: true });
  await expect(syncing).toBeVisible();
  const titleBox = await card
    .getByRole("link", { name: "e2e", exact: true })
    .boundingBox();
  const syncingBox = await syncing.boundingBox();
  expect(titleBox).not.toBeNull();
  expect(syncingBox).not.toBeNull();
  expect(syncingBox!.y).toBeGreaterThanOrEqual(
    titleBox!.y + titleBox!.height - 1,
  );
  releasePublication();
  await specificPublication;
  holdPublication = false;
  expect(publicationRequests).toBe(beforeSpecificSync + 1);

  const searchTrigger = page.getByRole("button", {
    name: "Search",
    exact: true,
  });
  await searchTrigger.click();
  let search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Amazing Grace");
  await expect(
    search.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await commitExternalLibraryChange(
    server.dataDir,
    "outdated.cho",
    "{title: Outdated}\n\n[C]New remote version\n",
  );
  const beforeStaleReload = publicationRequests;
  await page.reload();
  const outdated = card.getByRole("img", {
    name: "The cached copy is outdated",
    exact: true,
  });
  await expect(outdated).toBeVisible();
  expect(publicationRequests).toBe(beforeStaleReload);
  const stalePublication = page.waitForResponse(
    "**/api/libraries/e2e/publication.json",
  );
  await (await openSyncItem()).click();
  await stalePublication;
  await expect(outdated).toHaveCount(0);

  await availability.click();
  await expect(availability).toHaveAttribute("aria-checked", "false");
  await expect(card.getByText("Disabled", { exact: true })).toBeVisible();
  const disabledSyncOne = await openSyncItem();
  await expect(disabledSyncOne).toBeEnabled();
  const disabledPublication = page.waitForResponse(
    "**/api/libraries/e2e/publication.json",
  );
  const beforeDisabledSync = publicationRequests;
  await disabledSyncOne.click();
  await disabledPublication;
  expect(publicationRequests).toBe(beforeDisabledSync + 1);
  await page.keyboard.press("Escape");

  await commitExternalLibraryChange(
    server.dataDir,
    "disabled-outdated.cho",
    "{title: Disabled Outdated}\n\n[C]New disabled version\n",
  );
  const beforeDisabledReload = publicationRequests;
  await page.reload();
  await expect(availability).toHaveAttribute("aria-checked", "false");
  await expect(outdated).toBeVisible();
  expect(publicationRequests).toBe(beforeDisabledReload);

  publicationRequests = 0;
  const syncAll = page
    .getByRole("main")
    .getByRole("button", { name: "Sync libraries", exact: true });
  const syncAllResponse = page.waitForResponse("**/api/libraries");
  await syncAll.click();
  await syncAllResponse;
  await expect(syncAll).toBeEnabled();
  expect(publicationRequests).toBe(0);
  await expect(outdated).toBeVisible();

  let releaseIndexRefresh!: () => void;
  const indexRefreshGate = new Promise<void>((resolve) => {
    releaseIndexRefresh = resolve;
  });
  await page.route("**/api/libraries", async (route) => {
    await indexRefreshGate;
    await route.continue();
  });
  await searchTrigger.click();
  search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Amazing Grace");
  await expect(search.getByRole("status")).toBeVisible();
  await expect(
    search.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toHaveCount(0);
  releaseIndexRefresh();
  await expect(
    search.getByText("No songs found", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(availability).toHaveAttribute("aria-checked", "false");
  await searchTrigger.click();
  search = page.getByRole("dialog", { name: "Search" });
  await expect(
    search.getByRole("searchbox", { name: /Search songs/u }),
  ).toHaveValue("Amazing Grace");
  await expect(
    search.getByText("No songs found", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await availability.click();
  await expect(availability).toHaveAttribute("aria-checked", "true");
  await searchTrigger.click();
  search = page.getByRole("dialog", { name: "Search" });
  await expect(
    search.locator("li").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();
});

test("dropping multiple server files batches them into one commit", async ({
  page,
  server,
}) => {
  let commitRequests = 0;
  let releaseCommit!: () => void;
  const commitGate = new Promise<void>((resolve) => {
    releaseCommit = resolve;
  });
  await page.route("**/api/libraries/e2e/commit", async (route) => {
    commitRequests += 1;
    await commitGate;
    await route.continue();
  });
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e"));
  const names = Array.from({ length: 8 }, (_, index) => `batch-${index}.txt`);

  await dropFiles(page, "main ul", names);

  await expect(page.getByRole("status")).toContainText("Uploading 8/8");
  await expect(page.getByRole("progressbar")).toHaveAttribute("max", "8");
  releaseCommit();
  await expect(row(page, "batch-7.txt")).toBeVisible();
  for (const name of names) await expect(row(page, name)).toBeVisible();
  expect(commitRequests).toBe(1);
});

for (const [kind, library] of [
  ["server", "e2e"],
  ["browser-local", "local:library"],
] as const) {
  test(`${kind} library files can be managed`, async ({ page, server }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "showSaveFilePicker", {
        value: undefined,
        configurable: true,
      });
    });
    const rootUrl = appUrl(server.localUrl, `/lib/${library}`);
    await gotoApp(page, rootUrl);
    await exerciseBrowser(page, rootUrl, library);
  });
}

test("library browser back button uses structural parents on direct entry", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/nested"));
  const backButton = page
    .locator("header")
    .getByRole("link", { name: "Back", exact: true });
  await expect(backButton).toBeVisible();
  await backButton.click();
  await expect.poll(() => appPath(page.url())).toBe("/lib/e2e");

  await backButton.click();
  await expect.poll(() => appPath(page.url())).toBe("/");
  await expect(backButton).toHaveCount(0);
});

test("song and setlist pages return to library browsing", async ({
  page,
  server,
}) => {
  const rootUrl = appUrl(server.localUrl, "/lib/e2e");
  await gotoApp(page, rootUrl);
  const main = page.getByRole("main");

  await main.getByRole("link", { name: "amazing-grace.cho" }).click();
  await expect(page).toHaveURL(/\/lib\/e2e\/song\/amazing-grace\.cho$/u);
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect.poll(() => appPath(page.url())).toBe("/lib/e2e");
  await expect(
    main.getByRole("link", { name: "amazing-grace.cho" }),
  ).toBeVisible();

  await main.getByRole("link", { name: "e2e.setlist.musicociel" }).click();
  await expect(page).toHaveURL(
    /\/lib\/e2e\/setlist\/e2e\.setlist\.musicociel$/u,
  );
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect.poll(() => appPath(page.url())).toBe("/lib/e2e");
  await expect(
    main.getByRole("link", { name: "e2e.setlist.musicociel" }),
  ).toBeVisible();
});

test("top search switches to setlists and starts a session from one", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  const open = () =>
    page.getByRole("button", { name: "Search", exact: true }).click();
  await open();
  const search = page.getByRole("dialog", { name: "Search" });
  const filterTrigger = search.getByRole("button", {
    name: /Search filters/u,
  });
  await filterTrigger.click();
  const filtersPopup = search.getByRole("dialog", { name: "Search filters" });
  await expect(
    filtersPopup.getByRole("button", { name: "Songs" }),
  ).toHaveAttribute("aria-pressed", "true");
  await filtersPopup.getByRole("button", { name: "Setlists" }).click();
  await filterTrigger.click();
  await search
    .getByRole("searchbox", { name: "Search setlists" })
    .fill("E2E setlist");
  await expect(search.locator('a[href*="/song/"]')).toHaveCount(0);
  await search.getByRole("link", { name: /E2E setlist/u }).click();
  await expect(page).toHaveURL(/\/lib\/e2e\/setlist\//u);
  await expect(search).toHaveCount(0);

  await gotoApp(page, server.localUrl);
  await open();
  await expect(
    search.getByRole("searchbox", { name: "Search setlists" }),
  ).toBeVisible();
  await filterTrigger.click();
  await expect(
    filtersPopup.getByRole("button", { name: "Setlists" }),
  ).toHaveAttribute("aria-pressed", "true");
  await filterTrigger.click();
  await search.getByRole("button", { name: "Start session" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog.getByLabel("Session name")).toHaveValue("E2E setlist");
  await dialog.getByRole("button", { name: "Create session" }).click();
  await expect(page).toHaveURL(/#\/session\//u);
  await expect(search).toHaveCount(0);
});
