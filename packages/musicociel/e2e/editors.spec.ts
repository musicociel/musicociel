import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  appUrl,
  selectSong,
  startSession,
  waitForServiceWorkerControl,
  gotoApp,
  expectAppUrl,
  waitForAppUrl,
  answerConfirmDialog,
} from "./helpers.js";

async function currentHead(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch("/api/libraries", { cache: "no-store" });
    const libraries = (await response.json()) as Array<{
      name: string;
      head: string;
    }>;
    return libraries.find((library) => library.name === "e2e")?.head ?? "";
  });
}

async function writeLibraryFile(
  page: Page,
  path: string,
  content: string,
): Promise<void> {
  const head = await currentHead(page);
  const status = await page.evaluate(
    async ([filePath, fileContent, baseCommit]) => {
      const response = await fetch(
        `/api/libraries/e2e/files/${encodeURIComponent(filePath)}`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Base-Commit": baseCommit,
          },
          body: fileContent,
        },
      );
      return response.status;
    },
    [path, content, head] as const,
  );
  expect(status).toBeLessThan(300);
}

test("a file named new is edited instead of treated as a new song", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await writeLibraryFile(
    page,
    "new",
    "{title: Literal New Song}\n\n[C]Not a creation route\n",
  );
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/new"));
  await expect(page.getByRole("textbox", { name: "Source" })).toHaveValue(
    /Literal New Song/u,
  );
  await expect(page.getByLabel("File path", { exact: true })).toHaveCount(0);
});

test("a setlist file named new is opened instead of treated as a new setlist", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await writeLibraryFile(
    page,
    "new",
    "format: musicociel/1\ntype: setlist\ntitle: Literal New Setlist\nentries: []\n",
  );
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/setlist/new"));
  await expect(
    page.getByRole("heading", { name: "Literal New Setlist", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("File path", { exact: true })).toHaveCount(0);
});

test("dirty song drafts stay open when navigation is cancelled", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Dirty editor draft");
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/edit/minor-key-capo.cho"),
  );
  const source = page.getByRole("textbox", { name: "Source" });
  await expect(source).toBeVisible();
  await expect(source).toHaveValue(/Minor Key Capo/u);
  const draft = "{title: Draft}\nDraft lyrics\n";
  await source.fill(draft);
  await expect(source).toHaveValue(draft);
  const sessionButton = page.getByRole("link", {
    name: /^Back to session:/u,
  });
  await expect(sessionButton).toBeVisible();

  await sessionButton.click();
  await answerConfirmDialog(page, "Unsaved changes", "Cancel");

  await expectAppUrl(page, /\/lib\/e2e\/edit\/minor-key-capo\.cho$/u);
  await expect(source).toHaveValue(draft);
});

test("browser back after creating a song skips the transient editor", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit"));
  await page
    .getByLabel("File path", { exact: true })
    .fill("browser-back-created.cho");
  await page
    .getByRole("textbox", { name: "Source" })
    .fill("{title: Browser Back Created}\n[C]Created lyrics");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/browser-back-created.cho"),
  );

  await page.goBack();

  await expectAppUrl(page, server.localUrl);
});

test("a new song path alone prompts before leaving the editor", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Dirty new-song path");
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit"));
  const pathInput = page.getByLabel("File path", { exact: true });
  await expect(pathInput).toBeVisible();
  await pathInput.fill("path-only-draft.cho");
  await expect(
    page.getByRole("status", { name: /unsaved changes/i }),
  ).toBeVisible();

  const sessionButton = page.getByRole("link", {
    name: /^Back to session:/u,
  });
  await expect(sessionButton).toBeVisible();
  await sessionButton.click();
  await answerConfirmDialog(page, "Unsaved changes", "Cancel");

  await expectAppUrl(page, /\/lib\/e2e\/edit$/u);
  await expect(pathInput).toHaveValue("path-only-draft.cho");
});

test("the editor close button returns to the song or home", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/edit/amazing-grace.cho"),
  );
  const source = page.getByRole("textbox", { name: "Source" });
  await expect(source).toBeVisible();
  await expect(source).toHaveValue(/Amazing Grace/u);
  const original = await source.inputValue();
  await source.fill(`${original}\nDraft text`);

  const close = page.getByRole("link", {
    name: "Close editor",
    exact: true,
  });
  await close.click();
  await answerConfirmDialog(page, "Unsaved changes", "Cancel");
  await expectAppUrl(page, /\/lib\/e2e\/edit\/amazing-grace\.cho$/u);
  await source.fill(original);
  await close.click();
  await expectAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );

  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit"));
  await expect(source).toBeVisible();
  await page.getByRole("link", { name: "Close editor", exact: true }).click();
  await expectAppUrl(page, appUrl(server.localUrl, "/"));
});

test("dirty setlist drafts stay open when navigation is cancelled", async ({
  page,
  server,
}) => {
  await startSession(page, server, "Dirty setlist draft");
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/setlist"));
  await expect(page.getByLabel("File path", { exact: true })).toBeVisible();
  await selectSong(page, "Amazing Grace");
  const sessionButton = page.getByRole("link", {
    name: /^Back to session:/u,
  });
  await expect(sessionButton).toBeVisible();

  await sessionButton.click();
  await answerConfirmDialog(page, "Unsaved changes", "Cancel");

  await expectAppUrl(page, /\/lib\/e2e\/setlist$/u);
  await expect(page.getByRole("button", { name: "Add song" })).toBeVisible();
});

test("song editor preview includes leading header comments", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/edit/minor-key-capo.cho"),
  );
  const source = page.getByRole("textbox", { name: "Source" });
  await expect(source).toBeVisible();
  await expect(source).toHaveValue(/Minor Key Capo/u);
  await source.fill(
    "{comment: © Copyright}\n{title: Preview header}\n{artist: Preview artist}\n\n[C]Lyrics\n",
  );
  const previewHeader = page.locator("[data-editor-preview-header]");
  await expect(previewHeader).toBeVisible();
  await expect(previewHeader.locator("p")).toHaveText(
    /© Copyright\s*·\s*Preview artist/u,
  );
});

test("song creation keeps edits typed during the first save", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit"));
  await expect(page.getByRole("textbox", { name: "Source" })).toBeVisible();
  const pathInput = page.getByLabel("File path", { exact: true });
  await pathInput.fill("e2e-song-save-race.cho");
  const source = page.getByRole("textbox", { name: "Source" });
  const original = "{title: E2E first save}\n{key: C}\n[C]Original\n";
  const updated =
    "{title: E2E first save}\n{key: C}\n[C]Original and typed during save\n";
  await source.fill(original);
  const head = await currentHead(page);

  let releaseCreate!: () => void;
  let resolveCreateRequest!: () => void;
  const requestSeen = new Promise<void>((resolveSeen) => {
    resolveCreateRequest = resolveSeen;
  });
  const responseGate = new Promise<void>((resolveGate) => {
    releaseCreate = resolveGate;
  });
  let fileChecks = 0;
  let fileChecksAtUpdate = 0;
  let putRequests = 0;
  let sentCreate = "";
  let sentUpdate = "";
  await page.route(
    "**/api/libraries/e2e/files/e2e-song-save-race.cho*",
    async (route) => {
      const method = route.request().method();
      if (method === "GET") {
        fileChecks += 1;
        await route.continue();
        return;
      }
      if (method !== "PUT") {
        await route.continue();
        return;
      }
      expect(new URL(route.request().url()).pathname).toBe(
        "/api/libraries/e2e/files/e2e-song-save-race.cho",
      );
      putRequests += 1;
      if (putRequests === 1) {
        sentCreate = route.request().postData() ?? "";
        resolveCreateRequest();
        await responseGate;
      } else {
        sentUpdate = route.request().postData() ?? "";
        // The song page opened after this save reads the file too.
        fileChecksAtUpdate = fileChecks;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ commit: head }),
      });
    },
  );

  const createSave = page
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await requestSeen;
  expect(sentCreate).toBe(original);
  await source.fill(updated);
  const expectedNavigation = waitForAppUrl(
    page,
    (url) => url.pathname === "/lib/e2e/edit/e2e-song-save-race.cho",
    { timeout: 15_000 },
  );
  releaseCreate();
  await createSave;
  await expectedNavigation;
  await expect(
    page.getByRole("status", { name: "Unsaved changes" }),
  ).toBeVisible();
  expect(fileChecks).toBe(1);

  const updateResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/libraries/e2e/files/e2e-song-save-race.cho" &&
      response.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await updateResponse;
  expect(putRequests).toBe(2);
  expect(fileChecksAtUpdate).toBe(1);
  expect(sentUpdate).toBe(updated);
});

test("setlist paths normalize and saving preserves concurrent edits and offline content", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  const originalEntryCount = await page.locator("[data-setlist-entry]").count();
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/setlist"));
  const pathInput = page.getByLabel("File path", { exact: true });
  const saveButton = page.getByRole("button", {
    name: "Save",
    exact: true,
  });
  await expect(pathInput).toBeVisible();
  await expect(saveButton).toBeEnabled();
  await pathInput.fill("./setlists//./e2e-save-race.setlist.musicociel");
  await expect(pathInput).toHaveValue(
    "setlists/e2e-save-race.setlist.musicociel",
  );
  await selectSong(page, "Amazing Grace");
  const head = await currentHead(page);

  let releaseSave!: () => void;
  const responseGate = new Promise<void>((resolveGate) => {
    releaseSave = resolveGate;
  });
  let fileChecks = 0;
  let putRequests = 0;
  let sentSetlist = "";
  let updatedSetlist = "";
  const filePath = "setlists/e2e-save-race.setlist.musicociel";
  await page.route(`**/api/libraries/e2e/files/${filePath}*`, async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      fileChecks += 1;
      await route.continue();
      return;
    }
    if (method !== "PUT") {
      await route.continue();
      return;
    }
    putRequests += 1;
    if (putRequests === 1) {
      await responseGate;
    } else {
      updatedSetlist = route.request().postData() ?? "";
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ commit: head }),
    });
  });

  const firstSaveRequest = page.waitForRequest(
    (request) =>
      request.method() === "PUT" &&
      new URL(request.url()).pathname.startsWith("/api/libraries/e2e/files/"),
    { timeout: 15_000 },
  );
  const saveInFlight = saveButton.click();
  const request = await firstSaveRequest;
  expect(new URL(request.url()).pathname).toBe(
    `/api/libraries/e2e/files/${filePath}`,
  );
  sentSetlist = request.postData() ?? "";
  expect(sentSetlist.length > 0).toBe(true);
  await expect(pathInput).toBeDisabled();
  const firstRow = page.locator("[data-setlist-entry]").first();
  await firstRow.getByRole("button", { name: "Key, capo & comment" }).click();
  const optionsDialog = page.getByRole("dialog", {
    name: /Key, capo & comment/,
  });
  await optionsDialog
    .getByRole("combobox", { name: "Key", exact: true })
    .selectOption({ label: "D (−5)" });
  await optionsDialog.getByRole("button", { name: "Save" }).click();
  const expectedPath =
    "/lib/e2e/setlist/setlists/e2e-save-race.setlist.musicociel";
  const expectedNavigation = waitForAppUrl(
    page,
    (url) => url.pathname === expectedPath,
    { timeout: 15_000 },
  );
  releaseSave();
  await saveInFlight;
  await expectedNavigation;
  await expect(page.locator("[data-setlist-entry]")).toHaveCount(1);
  await expect(firstRow).toContainText("D");
  await selectSong(page, "Be Thou");
  await expect(page.locator("[data-setlist-entry]")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeEnabled();
  expect(fileChecks).toBeLessThanOrEqual(1);
  expect(sentSetlist).toContain("../amazing-grace.cho");

  const updateResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/libraries/e2e/files/${filePath}` &&
      response.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await updateResponse;
  expect(putRequests).toBe(2);
  expect(fileChecks).toBeLessThanOrEqual(1);
  expect(updatedSetlist).toContain("../be-thou-my-vision.cho");
  expect(updatedSetlist).toMatch(/key:\s*D/u);
  const backNavigation = waitForAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
    { timeout: 15_000 },
  );
  await page.goBack();
  await backNavigation;
  await expectAppUrl(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  await expect(page.locator("[data-setlist-entry]")).toHaveCount(
    originalEntryCount,
  );

  await page.unroute(`**/api/libraries/e2e/files/${filePath}*`);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/setlist"));
  await page
    .getByLabel("File path", { exact: true })
    .fill("setlists/offline-cached.setlist.musicociel");
  await selectSong(page, "Amazing Grace");
  const savedPath = waitForAppUrl(
    page,
    (url) =>
      url.pathname ===
      "/lib/e2e/setlist/setlists/offline-cached.setlist.musicociel",
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await savedPath;
  await waitForServiceWorkerControl(page);
  await page.context().setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expectAppUrl(
    page,
    appUrl(
      server.localUrl,
      "/lib/e2e/setlist/setlists/offline-cached.setlist.musicociel",
    ),
  );
  await expect(
    page.locator("[data-setlist-entry]").filter({ hasText: "Amazing Grace" }),
  ).toBeVisible();
});

test("setlist load failures can be retried and songs can be added via search", async ({
  page,
  server,
}) => {
  const setlistPath = "e2e.setlist.musicociel";
  const apiPath = `**/api/libraries/e2e/files/${setlistPath}*`;
  await gotoApp(
    page,
    appUrl(server.localUrl, `/lib/e2e/setlist/${setlistPath}`),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  await page.route(apiPath, (route) =>
    route.fulfill({ status: 503, body: "unavailable" }),
  );
  let failedLoadPutRequests = 0;
  const countFailedLoadPut = (request: { method(): string }) => {
    if (request.method() === "PUT") failedLoadPutRequests += 1;
  };
  page.on("request", countFailedLoadPut);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByText(
      "Could not load this setlist from the server. Retry before saving.",
    ),
  ).toBeVisible();
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await page.off("request", countFailedLoadPut);
  await page.unroute(apiPath);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  await expect(page.getByText("Amazing Grace").first()).toBeVisible();

  const beforeCount = await page.locator("[data-setlist-entry]").count();
  await selectSong(page, "Amazing Grace");
  await expect(page.locator("[data-setlist-entry]")).toHaveCount(
    beforeCount + 1,
  );

  const leave = gotoApp(page, appUrl(server.localUrl, "/lib/e2e/setlist"));
  await answerConfirmDialog(page, "Unsaved changes", "Discard changes");
  await leave;
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeEnabled();
  expect(failedLoadPutRequests).toBe(0);
});
