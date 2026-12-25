import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page, Response } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  createAccessLink,
  joinSession,
  openSessionPanel,
  redeemServerLink,
  startSession,
  waitForConnection,
  waitForCurrentSong,
} from "./helpers.js";

async function createPrivateSong(page: Page, baseUrl: string): Promise<void> {
  const created = await page.request.post(`${baseUrl}/api/libraries`, {
    data: { name: "private", public: false },
  });
  expect(created.status()).toBe(201);

  const response = await page.request.get(`${baseUrl}/api/libraries`);
  expect(response.status()).toBe(200);
  const libraries = (await response.json()) as Array<{
    name: string;
    head: string;
  }>;
  const library = libraries.find(({ name }) => name === "private");
  expect(library).toBeDefined();
  const song = await page.request.put(
    `${baseUrl}/api/libraries/private/files/songs/private.cho`,
    {
      headers: { "X-Base-Commit": library!.head },
      data: "{title: Private Song}\n\n[C]Private lyrics\n",
    },
  );
  expect(song.status()).toBe(200);
  await page.goto(baseUrl);
}

test("admins manage visible device rights without exposing unrelated grants", async ({
  browser,
  page,
  server,
}) => {
  const contexts: BrowserContext[] = [];
  const screenshotDirectory = process.env.MUSICOCIEL_PHASE4_SHOTS;
  const restrictedBaseUrl = `http://musicociel-test.localhost:${server.port}`;
  try {
    await createPrivateSong(page, server.localUrl);
    const bootstrapLink = await createAccessLink(page, {
      label: "Phase 4 A bootstrap",
      scope: "server",
      rights: ["createSessions"],
      additionalGrants: [
        { scope: "library:e2e", rights: ["view"] },
        { scope: "library:private", rights: ["admin"] },
      ],
    });
    const aContext = await browser.newContext({ serviceWorkers: "allow" });
    contexts.push(aContext);
    const aPage = await aContext.newPage();
    await redeemServerLink(
      aPage,
      server,
      bootstrapLink.secret,
      restrictedBaseUrl,
    );
    const roomId = await startSession(
      aPage,
      server,
      "Phase 4 A",
      restrictedBaseUrl,
    );
    const sessionTitle = await aPage.evaluate(async (id) => {
      const response = await fetch("/api/sessions");
      const sessions = (await response.json()) as Array<{
        id: string;
        title?: string;
      }>;
      return sessions.find((session) => session.id === id)?.title ?? id;
    }, roomId);
    expect(sessionTitle).not.toBe(roomId);
    await openSessionPanel(aPage);
    const adminLink = await createAccessLink(aPage, {
      label: "Phase 4 scoped admin",
      scope: `session:${roomId}`,
      rights: ["admin"],
      additionalGrants: [{ scope: "library:private", rights: ["admin"] }],
    });
    const followLink = await createAccessLink(aPage, {
      label: "Phase 4 follow",
      scope: `session:${roomId}`,
      preset: "follow",
    });
    const bContext = await browser.newContext({ serviceWorkers: "allow" });
    contexts.push(bContext);
    const bPage = await joinSession(
      bContext,
      server,
      followLink.secret,
      "Phase 4 B",
      { baseUrl: restrictedBaseUrl },
    );
    await aPage.goto(
      `${restrictedBaseUrl}/session/new?library=e2e&setlist=${encodeURIComponent("e2e.setlist.musicociel")}`,
    );
    await waitForConnection(aPage, true);
    await waitForCurrentSong(aPage);
    const freshRoomId = new URL(aPage.url()).pathname.split("/").at(-1);
    if (!freshRoomId) throw new Error("Fresh session creation returned no id");
    const freshSessionTitle = await aPage.evaluate(async (id) => {
      const response = await fetch("/api/sessions");
      const sessions = (await response.json()) as Array<{
        id: string;
        title: string;
      }>;
      return sessions.find((session) => session.id === id)?.title ?? id;
    }, freshRoomId);
    const bSessionsBefore = await bPage.evaluate(async () => {
      const response = await fetch("/api/sessions", { cache: "no-store" });
      return (await response.json()) as Array<{ id: string }>;
    });
    expect(bSessionsBefore.some((session) => session.id === freshRoomId)).toBe(
      false,
    );

    await aPage.goto(`${restrictedBaseUrl}/devices`);
    await aPage.getByRole("tab", { name: "Devices", exact: true }).click();
    const bCard = aPage.locator("#access-devices-tab li").filter({
      hasText: "Phase 4 B",
    });
    const ownCard = aPage.locator("#access-devices-tab li").filter({
      hasText: "Phase 4 A",
    });
    await expect(bCard).toBeVisible();
    await expect(
      ownCard.getByText("This device", { exact: true }),
    ).toBeVisible();
    await expect(
      ownCard.getByRole("button", { name: /Phase 4 A/u }),
    ).toHaveAttribute("aria-expanded", "false");
    const bExpand = bCard.getByRole("button", { name: /Phase 4 B/u });
    await expect(bExpand).toHaveAttribute("aria-expanded", "false");
    await expect(
      aPage.locator("#access-devices-tab li button[aria-expanded]"),
    ).toHaveCount(2);
    await expect(
      aPage.locator('#access-devices-tab li button[aria-expanded="true"]'),
    ).toHaveCount(0);
    await expect(bCard).toContainText(`Session: ${sessionTitle}: View`);
    await bExpand.click();
    await expect(bExpand).toHaveAttribute("aria-expanded", "true");
    const scopeSelects = bCard.getByLabel("Scope", { exact: true });
    await expect(scopeSelects).toHaveCount(1);
    await expect(scopeSelects.first()).toHaveValue(`session:${roomId}`);
    const initialScopeValues = await scopeSelects.evaluateAll((selects) =>
      selects.map((select) => (select as HTMLSelectElement).value),
    );
    expect(initialScopeValues).not.toContain(`session:${freshRoomId}`);
    const initialSelectedLabel = await scopeSelects
      .first()
      .locator("option:checked")
      .textContent();
    expect(initialSelectedLabel).toContain(sessionTitle);
    await expect(bCard.locator("fieldset section")).toHaveCount(1);

    const addScope = bCard.getByRole("button", {
      name: /Add (?:access|scope)/u,
    });
    await addScope.click();
    await scopeSelects.nth(1).selectOption("library:private");
    const privateSection = scopeSelects
      .nth(1)
      .locator("xpath=ancestor::section[1]");
    const privateView = privateSection.getByRole("checkbox", {
      name: "View",
      exact: true,
    });
    await expect(privateView).toBeChecked();
    await addScope.click();
    await scopeSelects.nth(2).selectOption(`session:${freshRoomId}`);
    const freshSelectedLabel = await scopeSelects
      .nth(2)
      .locator("option:checked")
      .textContent();
    expect(freshSelectedLabel).toContain(freshSessionTitle);
    const freshSessionSection = scopeSelects
      .nth(2)
      .locator("xpath=ancestor::section[1]");
    const freshSessionView = freshSessionSection.getByRole("checkbox", {
      name: "View",
      exact: true,
    });
    await expect(freshSessionView).toBeChecked();

    if (screenshotDirectory) {
      await mkdir(screenshotDirectory, { recursive: true });
      await aPage.setViewportSize({ width: 320, height: 640 });
      await bCard.scrollIntoViewIfNeeded();
      await aPage.screenshot({
        path: join(screenshotDirectory, "devices-320x640.png"),
        fullPage: true,
      });
      await aPage.setViewportSize({ width: 1280, height: 800 });
      await bCard.scrollIntoViewIfNeeded();
      await aPage.screenshot({
        path: join(screenshotDirectory, "devices-1280x800.png"),
        fullPage: true,
      });
    }
    await expect(bExpand).toHaveAttribute("aria-expanded", "true");
    const patchResponses: Array<{ scope: string; status: number }> = [];
    const onPatchResponse = (response: Response) => {
      if (
        response.request().method() !== "PATCH" ||
        !new URL(response.url()).pathname.endsWith("/grants")
      )
        return;
      const data = response.request().postData();
      if (!data) return;
      patchResponses.push({
        scope: (JSON.parse(data) as { scope: string }).scope,
        status: response.status(),
      });
    };
    aPage.on("response", onPatchResponse);
    const saveButton = bCard.getByRole("button", {
      name: "Save",
      exact: true,
    });
    await saveButton.click();
    await expect.poll(() => patchResponses.length).toBe(2);
    aPage.off("response", onPatchResponse);
    expect(patchResponses).toEqual([
      { scope: "library:private", status: 204 },
      { scope: `session:${freshRoomId}`, status: 204 },
    ]);
    await expect(saveButton).toBeDisabled();
    await expect(bCard).toContainText(`Session: ${freshSessionTitle}: View`);

    await bPage.goto(`${restrictedBaseUrl}/lib/private/song/songs/private.cho`);
    await expect(bPage.getByText("Private lyrics").first()).toBeVisible();
    const bSessionsAfter = await bPage.evaluate(async () => {
      const response = await fetch("/api/sessions", { cache: "no-store" });
      return (await response.json()) as Array<{
        id: string;
        rights: string[];
      }>;
    });
    expect(
      bSessionsAfter.find((session) => session.id === freshRoomId)?.rights,
    ).toContain("view");

    const savedScopeValues = await scopeSelects.evaluateAll((selects) =>
      selects.map((select) => (select as HTMLSelectElement).value),
    );
    const savedFreshSessionIndex = savedScopeValues.indexOf(
      `session:${freshRoomId}`,
    );
    expect(savedFreshSessionIndex).toBeGreaterThanOrEqual(0);
    const savedFreshSessionView = scopeSelects
      .nth(savedFreshSessionIndex)
      .locator("xpath=ancestor::section[1]")
      .getByRole("checkbox", { name: "View", exact: true });
    await expect(savedFreshSessionView).toBeChecked();
    await expect(savedFreshSessionView).toBeEnabled();
    await savedFreshSessionView.click();
    await expect(scopeSelects).toHaveCount(2);
    await bCard.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(bExpand).toHaveAttribute("aria-expanded", "false");
    await bExpand.click();
    const reopenedScopeSelects = bCard.getByLabel("Scope", { exact: true });
    await expect(reopenedScopeSelects).toHaveCount(3);
    const reopenedScopeValues = await reopenedScopeSelects.evaluateAll(
      (selects) => selects.map((select) => (select as HTMLSelectElement).value),
    );
    const freshSessionIndex = reopenedScopeValues.indexOf(
      `session:${freshRoomId}`,
    );
    const privateScopeIndex = reopenedScopeValues.indexOf("library:private");
    expect(freshSessionIndex).toBeGreaterThanOrEqual(0);
    expect(privateScopeIndex).toBeGreaterThanOrEqual(0);
    await expect(
      reopenedScopeSelects
        .nth(freshSessionIndex)
        .locator("xpath=ancestor::section[1]")
        .getByRole("checkbox", { name: "View", exact: true }),
    ).toBeChecked();

    const privateScopeSelect = reopenedScopeSelects.nth(privateScopeIndex);
    await expect(privateScopeSelect).toHaveValue("library:private");
    await privateScopeSelect
      .locator("xpath=ancestor::section[1]")
      .getByRole("button")
      .click();
    await expect(bCard.locator("fieldset section")).toHaveCount(2);
    const removePrivateResponse = aPage.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname.endsWith("/grants") &&
        response.request().postData()?.includes("library:private") === true,
    );
    await bCard.getByRole("button", { name: "Save", exact: true }).click();
    expect((await removePrivateResponse).status()).toBe(204);
    const bLibrariesAfterRemoval = await bPage.evaluate(async () => {
      const response = await fetch("/api/libraries", { cache: "no-store" });
      return (await response.json()) as Array<{ name: string }>;
    });
    expect(
      bLibrariesAfterRemoval.some((library) => library.name === "private"),
    ).toBe(false);

    const cContext = await browser.newContext({ serviceWorkers: "allow" });
    contexts.push(cContext);
    const cPage = await joinSession(
      cContext,
      server,
      adminLink.secret,
      "Phase 4 C",
      { baseUrl: restrictedBaseUrl },
    );
    await cPage.goto(`${restrictedBaseUrl}/devices`);
    await cPage.getByRole("tab", { name: "Devices", exact: true }).click();
    const aCard = cPage.locator("#access-devices-tab li").filter({
      hasText: "Phase 4 A",
    });
    await expect(aCard).toBeVisible();
    await expect(aCard).not.toContainText("e2e");
    const aExpand = aCard.getByRole("button", { name: /Phase 4 A/u });
    await expect(aExpand).toHaveAttribute("aria-expanded", "false");
    await aExpand.click();
    const protectedRows = aCard.locator("fieldset section");
    await expect(protectedRows).toHaveCount(2);
    await expect(
      aCard.getByRole("button", { name: /Remove scope/u }),
    ).toHaveCount(0);
    const protectedSessionAdmin = protectedRows
      .filter({ hasText: "Administer session" })
      .getByRole("checkbox", { name: "Administer session", exact: true });
    await expect(protectedSessionAdmin).toBeChecked();
    await expect(protectedSessionAdmin).toBeDisabled();
    const protectedLibraryAdmin = protectedRows
      .filter({ hasText: "Administer library" })
      .getByRole("checkbox", { name: "Administer library", exact: true });
    await expect(protectedLibraryAdmin).toBeChecked();
    await expect(protectedLibraryAdmin).toBeDisabled();
    const visibleScopeOptions = await aCard
      .getByLabel("Scope", { exact: true })
      .locator("option")
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value),
      );
    expect(visibleScopeOptions).not.toContain("library:e2e");
    expect(visibleScopeOptions).not.toContain(`session:${freshRoomId}`);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
