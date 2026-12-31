import { expect, test } from "./fixtures.js";
import { join } from "node:path";
import {
  appUrl,
  authenticateAsAdmin,
  desktopViewport,
  expectPageFits,
  openAccessPage,
  openSessionPanel,
  startSession,
  gotoApp,
  openSessionActivity,
  closeSessionPanel,
  createGuestPassFromUi,
  clickPopup,
} from "./helpers.js";

test("phone home and Guest QR fit a 390px viewport", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticateAsAdmin(page, server);
  const usersResponse = await page.request.get(
    `${server.localUrl}/api/auth/users`,
  );
  const userPayload = (await usersResponse.json()) as {
    items: Array<{ id: string; localUsername?: string }>;
  };
  const admin = userPayload.items.find(
    (user) => user.localUsername === "admin",
  );
  if (!admin) throw new Error("Admin fixture did not create a local user");
  const serverRoles = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: `user:${admin.id}`,
        scope: "server",
        roles: ["admin", "createLibraries", "createSessions"],
      },
    },
  );
  expect(serverRoles.status()).toBe(200);
  await expect(
    page.getByRole("link", { name: "e2e", exact: true }),
  ).toBeVisible();
  await expectPageFits(page);

  await page.setViewportSize(desktopViewport);
  await startSession(page, server, "Phone layout leader", server.localUrl);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectPageFits(page);
  await createGuestPassFromUi(page, {
    label: "Phone guest",
    role: "follower",
  });
  const qr = page.getByRole("img", { name: "QR code", exact: true });
  await expect(qr).toBeVisible();
  await expectPageFits(page);
  const fits = await qr.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= window.innerWidth;
  });
  expect(fits).toBe(true);
});

test("small-phone routes fit at 320px and 360px", async ({
  page,
  server,
  emptyServer,
}) => {
  const screenshots = process.env.MUSICOCIEL_SCREENSHOT_DIR;
  const sizes = [
    { width: 320, height: 640 },
    { width: 360, height: 740 },
  ];
  await page.addInitScript(() =>
    localStorage.setItem("musicociel.theme", "light"),
  );
  const capture = async (name: string, target = page) => {
    for (const size of sizes) {
      await target.setViewportSize(size);
      await expectPageFits(target);
      if (screenshots)
        await target.screenshot({
          path: join(screenshots, `${name}-${size.width}x${size.height}.png`),
        });
    }
  };
  const expectStepperGroupsFit = async (settingsSelector: string) => {
    const groups = await page
      .locator(settingsSelector)
      .locator("[data-stepper-group]")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            left: bounds.left,
            right: bounds.right,
            top: bounds.top,
            bottom: bounds.bottom,
            viewportWidth: window.innerWidth,
          };
        }),
      );
    expect(groups).toHaveLength(3);
    for (const group of groups) {
      expect(group.left).toBeGreaterThanOrEqual(0);
      expect(group.right).toBeLessThanOrEqual(group.viewportWidth);
    }
    for (let first = 0; first < groups.length; first += 1) {
      for (let second = first + 1; second < groups.length; second += 1) {
        const a = groups[first]!;
        const b = groups[second]!;
        expect(
          a.left < b.right &&
            a.right > b.left &&
            a.top < b.bottom &&
            a.bottom > b.top,
        ).toBe(false);
      }
    }
    expect(groups[0]!.bottom).toBeLessThanOrEqual(groups[1]!.top + 1);
    expect(groups[0]!.bottom).toBeLessThanOrEqual(groups[2]!.top + 1);
  };

  await gotoApp(page, emptyServer.localUrl);
  await expect(
    page.getByText("No libraries yet.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator("header").getByRole("button", { name: "Search", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator("main").getByRole("button", { name: "Search", exact: true }),
  ).toHaveCount(0);
  await capture("home-empty");

  await authenticateAsAdmin(page, server);
  const usersResponse = await page.request.get(
    `${server.localUrl}/api/auth/users`,
  );
  const userPayload = (await usersResponse.json()) as {
    items: Array<{ id: string; localUsername?: string }>;
  };
  const admin = userPayload.items.find(
    (user) => user.localUsername === "admin",
  );
  if (!admin) throw new Error("Admin fixture did not create a local user");
  const serverRoles = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: `user:${admin.id}`,
        scope: "server",
        roles: ["admin", "createLibraries", "createSessions"],
      },
    },
  );
  expect(serverRoles.status()).toBe(200);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "e2e", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator("header").getByRole("button", { name: "Search", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator("main").getByRole("button", { name: "Search", exact: true }),
  ).toHaveCount(0);
  await capture("home-libraries");
  await page.getByRole("button", { name: "Add a library" }).click();
  await expect(page.getByLabel("Library name", { exact: true })).toBeFocused();
  await capture("library-add");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Add a library" }).click();
  const addLibraryDialog = page.getByRole("dialog");
  await expect(addLibraryDialog.getByLabel(/Public \(anyone/u)).toHaveCount(0);
  await addLibraryDialog.getByLabel("Library name").fill("small-phone");
  await addLibraryDialog
    .getByRole("button", { name: "Create library" })
    .click();
  const libraryCard = page.locator("section section").filter({
    has: page.getByRole("heading", { name: "small-phone", exact: true }),
  });
  await expect(libraryCard).toBeVisible();
  await expect(
    libraryCard.getByText("Private library", { exact: true }),
  ).toHaveCount(1);
  const classViewer = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: "anonymous",
        scope: "library:",
        roles: ["viewer"],
        level: "admin",
      },
    },
  );
  expect(classViewer.status()).toBe(200);
  await page.reload();
  await expect(
    page
      .locator("section section")
      .filter({ hasText: "small-phone" })
      .getByText("Private library", { exact: true }),
  ).toHaveCount(0);
  await libraryCard
    .getByRole("button", { name: "Actions for small-phone" })
    .click();
  const accessPage = await clickPopup(
    page,
    libraryCard.getByRole("menuitem", { name: "Manage access" }),
  );
  await expect(
    accessPage.getByRole("heading", { name: "Add access", exact: true }),
  ).toBeVisible();
  await capture("library-access", accessPage);
  await accessPage.close();
  await libraryCard
    .getByRole("button", { name: "Actions for small-phone" })
    .click();
  await libraryCard.getByRole("menuitem", { name: "Remove" }).click();
  await expect(
    page.getByRole("dialog", { name: "Remove library" }),
  ).toBeVisible();
  await capture("library-remove-confirm");
  await page.keyboard.press("Escape");

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await expect(
    page.getByRole("heading", { name: "Amazing Grace" }),
  ).toBeVisible();
  await capture("song");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .locator("#header-more-menu")
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await capture("song-page-settings");
  await page.setViewportSize(sizes[0]!);
  await expectStepperGroupsFit("#song-settings");
  await page.setViewportSize({ width: 400, height: sizes[0]!.height });
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.setViewportSize(sizes[0]!);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("song-delete-confirm");
  await page.keyboard.press("Escape");

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/edit/amazing-grace.cho"),
  );
  await expect(page.getByRole("textbox", { name: "Source" })).toBeVisible();
  await capture("song-editor");
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  await capture("setlist-editor");

  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const searchDialog = page.getByRole("dialog", { name: "Search" });
  const searchInput = searchDialog.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await searchInput.fill("");
  await expect(searchDialog.locator("li").nth(1)).toBeVisible();
  await capture("search-overlay");
  await page.setViewportSize(sizes[0]!);
  const resultsArea = searchDialog.locator(".overflow-y-auto");
  await resultsArea.evaluate((list) => {
    const firstResult = list.querySelector("li");
    const resultList = list.querySelector("ul");
    if (!firstResult || !resultList) return;
    for (let index = 0; index < 12; index += 1)
      resultList.appendChild(firstResult.cloneNode(true));
    list.scrollTop = list.scrollHeight;
  });
  await resultsArea.dispatchEvent("touchmove", { bubbles: true });
  await expect(searchInput).not.toBeFocused();
  await page.keyboard.press("Escape");

  await openAccessPage(page, server);
  await expect(
    page.getByRole("link", { name: "Users", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Invites", exact: true }),
  ).toBeVisible();
  await gotoApp(page, `${server.localUrl}/auth/invites`);
  await expect(
    page.getByRole("heading", { name: "Invites", exact: true }),
  ).toBeVisible();
  await capture("access-invites");
  await gotoApp(page, `${server.localUrl}/auth/devices`);
  await expect(
    page.getByRole("heading", { name: "Devices", exact: true }),
  ).toBeVisible();
  await capture("access-devices");

  await page.setViewportSize(desktopViewport);
  const activeRoom = await startSession(page, server, "Small phone review");
  await capture("session");
  await gotoApp(page, server.localUrl);
  await expect(
    page.getByRole("link", { name: /^Back to session:/u }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const homeSearch = page.getByRole("dialog", { name: "Search" });
  await homeSearch
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Chord Style");
  const unplannedResult = homeSearch
    .locator("li")
    .filter({ hasText: "Chord Style" });
  await expect(unplannedResult).toBeVisible();
  await expect(
    unplannedResult.getByRole("button", {
      name: "Add to plan",
    }),
  ).toBeVisible();
  await expect(
    unplannedResult.getByRole("button", {
      name: "Add and make current",
    }),
  ).toBeVisible();
  await capture("home-current-session-search");
  await page.keyboard.press("Escape");
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/be-thou-my-vision.cho"),
  );
  await expect(
    page.getByRole("heading", { name: "Be Thou My Vision", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Make current", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await capture("song-page-session-actions");
  await page.setViewportSize(sizes[0]!);
  const songTitle = page.locator("header h1");
  expect(
    await songTitle.evaluate(
      (element) => element.getBoundingClientRect().width,
    ),
  ).toBeGreaterThanOrEqual(100);
  await expect(
    page
      .locator("header")
      .getByRole("button", { name: "Display settings", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "More", exact: true }).click();
  const songMenuSettings = page
    .locator("#header-more-menu")
    .getByRole("button", { name: "Display settings", exact: true });
  await expect(songMenuSettings).toBeVisible();
  await songMenuSettings.click();
  await expect(page.locator("#song-settings")).toBeVisible();
  await page.evaluate(() =>
    localStorage.setItem("musicociel.settingsOpen", "false"),
  );
  await gotoApp(page, appUrl(server.localUrl, `/session/${activeRoom}`));
  await expect(page.locator(".session-topbar")).toBeVisible();
  await page.setViewportSize(sizes[0]!);
  const sessionTitle = page.locator(".session-topbar h1");
  expect(
    await sessionTitle.evaluate(
      (element) => element.getBoundingClientRect().width,
    ),
  ).toBeGreaterThanOrEqual(100);
  await expect(
    page
      .locator(".session-topbar")
      .getByRole("button", { name: "Display settings", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "More", exact: true }).click();
  const sessionMenuSettings = page
    .locator("#header-more-menu")
    .getByRole("button", { name: "Display settings", exact: true });
  await expect(sessionMenuSettings).toBeVisible();
  await sessionMenuSettings.click();
  await expect(page.locator("#session-settings")).toBeVisible();
  await expectStepperGroupsFit("#session-settings");
  if (screenshots)
    await page.screenshot({
      path: join(screenshots, "session-view-settings-320x640.png"),
    });
  await page.setViewportSize({ width: 400, height: sizes[0]!.height });
  await page
    .locator(".session-topbar")
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.setViewportSize(sizes[0]!);
  await openSessionPanel(page);
  await capture("session-panel");
  await page.setViewportSize(sizes[0]!);
  const sessionPanelBounds = await page
    .getByRole("dialog", { name: "Session", exact: true })
    .evaluate((panel) => {
      const bounds = panel.getBoundingClientRect();
      return {
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
      };
    });
  expect(sessionPanelBounds).toEqual({
    left: 0,
    top: 0,
    width: 320,
    height: 640,
  });
  const firstPlanRow = page.locator(".plan-row").first();
  const planActions = firstPlanRow.getByRole("button", { name: "Actions" });
  const planMenu = page.locator("#plan-actions-0");
  for (const size of sizes) {
    await page.setViewportSize(size);
    await planActions.click();
    await expect(planMenu).toBeVisible();
    const aligned = await planActions.evaluate((button) => {
      const menu = document.getElementById("plan-actions-0");
      if (!menu) return false;
      const anchorBounds = button.getBoundingClientRect();
      const menuBounds = menu.getBoundingClientRect();
      return (
        Math.abs(menuBounds.right - anchorBounds.right) <= 1 &&
        (menuBounds.top >= anchorBounds.bottom - 1 ||
          menuBounds.bottom <= anchorBounds.top + 1) &&
        menuBounds.left >= 0 &&
        menuBounds.right <= window.innerWidth
      );
    });
    expect(aligned).toBe(true);
    if (screenshots)
      await page.screenshot({
        path: join(
          screenshots,
          `session-songs-${size.width}x${size.height}.png`,
        ),
      });
    await planActions.click();
    await expect(planMenu).toBeHidden();
  }
  await page.setViewportSize(sizes[0]!);
  await planActions.click();
  await page
    .locator("#plan-actions-0")
    .getByRole("button", { name: "Key, capo & comment…" })
    .click();
  await expect(planMenu).toBeHidden();
  await expect(
    page.getByRole("dialog", { name: /Key, capo & comment/u }),
  ).toBeVisible();
  await capture("session-plan-key-capo");
  await page.keyboard.press("Escape");
  await openSessionActivity(page);
  await capture("session-activity");
  await createGuestPassFromUi(page, {
    label: "Small phone guest",
    role: "follower",
  });
  await expect(
    page.getByRole("img", { name: "QR code", exact: true }),
  ).toBeVisible();
  await capture("session-share-dialog");
  await gotoApp(page, appUrl(server.localUrl, `/session/${activeRoom}/manage`));
  await capture("session-people");
  await closeSessionPanel(page);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const sessionSearch = page.getByRole("dialog", { name: "Search" });
  const sessionSearchInput = sessionSearch.getByRole("searchbox", {
    name: /Search songs/u,
  });
  await sessionSearchInput.fill("wretch");
  const searchedSong = sessionSearch
    .locator("li")
    .filter({ hasText: "Amazing Grace" })
    .first();
  await expect(searchedSong).toBeVisible({ timeout: 30_000 });
  await expect(sessionSearch.locator("li")).toHaveCount(1);
  await expect(
    searchedSong.getByRole("button", { name: "Add to plan" }),
  ).toBeVisible();
  await capture("session-search");
  await page.keyboard.press("Escape");
});

test("setlist song settings move into the More menu on small phones", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await page
    .locator("[data-setlist-entry]")
    .first()
    .locator("button")
    .first()
    .click();

  const header = page.locator("header").first();
  const directSettings = header.getByRole("button", {
    name: "Display settings",
    exact: true,
  });
  await expect(directSettings).toHaveCount(0);
  await header.getByRole("button", { name: "More", exact: true }).click();
  await page
    .locator("#header-more-menu")
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Hide display settings", exact: true }),
  ).toBeVisible();
});

test("shared headers keep their order and settings close buttons stay on the first row", async ({
  page,
  server,
}) => {
  const room = await startSession(page, server, "Header order");
  await page.setViewportSize({ width: 320, height: 740 });

  const checkHeader = async (
    url: string,
    selector: string,
    sessionPage = false,
    hasBack = false,
  ) => {
    await gotoApp(page, url);
    const header = page.locator(selector).first();
    const back = header.getByRole("link", { name: "Back", exact: true });
    const brand = header.locator('a[aria-label="Musicociel"]');
    const search = header.getByRole("button", {
      name: "Search",
      exact: true,
    });
    const current = sessionPage
      ? header.locator("button[aria-pressed]")
      : header.getByRole("link", { name: /^Back to session:/u });
    const title = header.locator("h1").first();
    const more = header.getByRole("button", { name: "More", exact: true });

    if (hasBack) await expect(brand).toBeHidden();
    else await expect(brand).toBeVisible();
    await expect(search).toBeVisible();
    await expect(current).toBeVisible();
    await expect(title).toBeVisible();
    await expect(more).toBeVisible();
    if (hasBack) await expect(back).toBeVisible();
    else await expect(back).toHaveCount(0);
    const orderedControls = [
      ...(hasBack ? [back] : [brand]),
      search,
      current,
      title,
      more,
    ];
    const controls = await Promise.all(
      orderedControls.map((control) => control.boundingBox()),
    );
    for (const bounds of controls) expect(bounds).not.toBeNull();
    for (let index = 1; index < controls.length; index += 1)
      expect(controls[index - 1]!.x).toBeLessThan(controls[index]!.x);
    expect(
      await header.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
  };

  await checkHeader(server.localUrl, "header");
  await checkHeader(
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
    "header.song-topbar",
    false,
    true,
  );
  await checkHeader(
    appUrl(server.localUrl, "/lib/e2e/edit/amazing-grace.cho"),
    "header",
  );
  await checkHeader(
    appUrl(server.localUrl, `/session/${room}`),
    "header.session-topbar",
    true,
  );
  await checkHeader(appUrl(server.localUrl, "/lib/e2e"), "header", false, true);
  await gotoApp(page, server.localUrl);
  await page
    .locator("header")
    .getByRole("button", { name: "Search", exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
  await page.keyboard.press("Escape");

  const openSettings = async (route: "song" | "session", width: number) => {
    await page.setViewportSize({ width, height: 740 });
    if (width < 400) {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page
        .getByRole("button", { name: "Display settings", exact: true })
        .click();
    } else {
      await page
        .getByRole("button", { name: "Display settings", exact: true })
        .click();
    }
    const settings = page.locator(
      route === "song" ? "#song-settings" : "#session-settings",
    );
    const firstControl = settings.locator("button").first();
    const close = settings.getByRole("button", {
      name: "Hide display settings",
      exact: true,
    });
    await expect(close).toBeVisible();
    const bounds = await Promise.all([
      firstControl.boundingBox(),
      close.boundingBox(),
    ]);
    expect(bounds[0]).not.toBeNull();
    expect(bounds[1]).not.toBeNull();
    expect(bounds[1]!.y).toBeLessThan(bounds[0]!.y + bounds[0]!.height);
    await close.click();
  };

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  for (const width of [1280, 360]) await openSettings("song", width);
  await gotoApp(page, appUrl(server.localUrl, `/session/${room}`));
  for (const width of [1280, 360]) await openSettings("session", width);
});

test("More menu stays above display settings and closes them on song and session views", async ({
  page,
  server,
}) => {
  const viewportSizes = [
    { width: 1280, height: 800 },
    { width: 320, height: 640 },
  ];

  async function verifySurface(
    panelSelector: string,
    topbarSelector: string,
    width: number,
  ) {
    const panel = page.locator(panelSelector);
    const topbar = page.locator(topbarSelector);
    const openSettings = async () => {
      if (width <= 399) {
        await page.getByRole("button", { name: "More", exact: true }).click();
        await page
          .locator("#header-more-menu")
          .getByRole("button", { name: "Display settings", exact: true })
          .click();
      } else {
        await topbar
          .getByRole("button", { name: "Display settings", exact: true })
          .click();
      }
      await expect(panel).toBeVisible();
    };

    await page.setViewportSize(
      viewportSizes.find((size) => size.width === width)!,
    );
    await openSettings();
    await page.getByRole("button", { name: "More", exact: true }).click();
    const menu = page.locator("#header-more-menu");
    const receivesHit = await menu.evaluate((element) => {
      const firstItem = Array.from(element.querySelectorAll("button")).find(
        (button) => button.getClientRects().length > 0,
      );
      if (!firstItem) return false;
      const bounds = firstItem.getBoundingClientRect();
      const hit = document.elementFromPoint(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
      );
      return hit !== null && element.contains(hit);
    });
    expect(receivesHit).toBe(true);
    if (width <= 399) {
      await menu
        .getByRole("button", {
          name: "Hide display settings",
          exact: true,
        })
        .click();
      await expect(panel).toHaveCount(0);
      await expect
        .poll(() =>
          page.evaluate(() => localStorage.getItem("musicociel.settingsOpen")),
        )
        .toBe("false");
      await openSettings();
    } else {
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    }
    await panel
      .getByRole("button", { name: "Hide display settings", exact: true })
      .click();
    await expect(panel).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem("musicociel.settingsOpen")),
      )
      .toBe("false");
  }

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await expect(
    page.getByRole("heading", { name: "Amazing Grace", exact: true }),
  ).toBeVisible();
  await verifySurface("#song-settings", ".song-topbar", 1280);
  await verifySurface("#song-settings", ".song-topbar", 320);

  await page.setViewportSize(viewportSizes[0]!);
  await startSession(page, server, "Display settings leader", server.localUrl);
  await verifySurface("#session-settings", ".session-topbar", 1280);
  await verifySurface("#session-settings", ".session-topbar", 320);
});
