import type { Browser, BrowserContext, Page } from "@playwright/test";
import { expect, test, type E2EServer } from "./fixtures.js";
import { appLinkParams } from "../src/core/app-link.js";
import {
  appUrl,
  appHref,
  addSongToSessionPlan,
  addUserViaAccess,
  authenticateAsAdmin,
  closeSessionPanel,
  createAdminViaBootstrap,
  createGuestPassFromUi,
  joinSession,
  openAccessPage,
  openLibraryActions,
  openMoreMenu,
  openSessionPanel,
  selectSubjectByName,
  signIn,
  startSession,
  waitForConnection,
  waitForCurrentSong,
  gotoApp,
  waitForAppUrl,
} from "./helpers.js";

const localPassword = "common-flow-password";

interface MemberContext {
  context: BrowserContext;
  page: Page;
}

async function createGroup(page: Page, server: E2EServer): Promise<void> {
  await openAccessPage(page, server);
  await page.getByRole("button", { name: "Groups", exact: true }).click();
  await page.getByPlaceholder("Group name", { exact: true }).fill("Band");
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await expect(page.getByText("Band", { exact: true })).toBeVisible();
}

async function createLibrary(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "Libraries", exact: true }).click();
  await page
    .getByRole("button", { name: "Add a library", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add a library" });
  await dialog.getByLabel("Library name", { exact: true }).fill(name);
  await dialog
    .getByRole("button", { name: "Create library", exact: true })
    .click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

async function seedBandSong(
  page: Page,
  server: E2EServer,
  library: string,
): Promise<void> {
  const response = await page.request.put(
    `${server.localUrl}/api/libraries/${encodeURIComponent(library)}/files/songs/band-hymn.cho`,
    {
      data: "{title: Band Hymn}\n{key: C}\n\n[C]Band lyrics\n",
      headers: { "Content-Type": "text/plain" },
    },
  );
  expect(response.status()).toBe(200);
}

async function grantGroupLibraryViewer(
  page: Page,
  server: E2EServer,
  library: string,
  groupName: string,
): Promise<void> {
  await gotoApp(page, server.localUrl);
  await openLibraryActions(page, library);
  await page.getByRole("menuitem", { name: "Access", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: `Access: ${library}` });
  await selectSubjectByName(page, "Find a person, group, or device", groupName);
  await drawer.getByRole("button", { name: "Grant access" }).click();
  const grant = drawer.getByRole("listitem").filter({ hasText: groupName });
  await expect(grant.getByRole("checkbox", { name: "Viewer" })).toBeChecked();
  await drawer
    .getByRole("button", { name: `Close Access: ${library}` })
    .click();
  await page
    .getByRole("dialog", { name: "Libraries" })
    .getByRole("button", { name: "Close Libraries" })
    .click();
}

async function createBandLibrary(
  page: Page,
  server: E2EServer,
  library: string,
): Promise<void> {
  await createGroup(page, server);
  await gotoApp(page, server.localUrl);
  await createLibrary(page, library);
  await seedBandSong(page, server, library);
  await grantGroupLibraryViewer(page, server, library, "Band");
}

async function createGroupInvite(
  page: Page,
  server: E2EServer,
  groupName: string,
  label: string,
): Promise<string> {
  await openAccessPage(page, server);
  await page.getByRole("button", { name: "Invites", exact: true }).click();
  await page.getByRole("button", { name: "New invite", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "New invite" });
  await drawer.getByLabel("Invite label").fill(label);
  await selectSubjectByName(page, "Find a group", groupName);
  await drawer.getByRole("button", { name: "Create invite" }).click();
  const inviteUrl = (await drawer.locator("code").textContent())?.trim();
  if (!inviteUrl) throw new Error("Invite link was not displayed");
  return inviteUrl;
}

async function acceptGroupInvite(
  browser: Browser,
  inviteUrl: string,
  username: string,
  name: string,
  password = localPassword,
): Promise<MemberContext> {
  const context = await browser.newContext({ serviceWorkers: "allow" });
  const page = await context.newPage();
  await gotoApp(page, inviteUrl);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Display name").fill(name);
  await page.getByLabel("Password").fill(password);
  await page
    .locator("form")
    .getByRole("button", { name: "Create account & join", exact: true })
    .click();
  await expect(
    page.getByText("Account created and access granted.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  await waitForAppUrl(page, (url) => url.pathname === "/");
  return { context, page };
}

async function openBandSong(
  page: Page,
  server: E2EServer,
  library: string,
  expectedLyrics = "Band lyrics",
): Promise<void> {
  await gotoApp(page, server.localUrl);
  const songLink = page.getByRole("link", { name: "Band Hymn", exact: true });
  await expect(songLink).toBeVisible();
  await expect(songLink).toHaveAttribute(
    "href",
    appHref(`/lib/${library}/song/songs/band-hymn.cho`),
  );
  await songLink.click();
  await expect(
    page.getByRole("heading", { name: "Band Hymn", exact: true }),
  ).toBeVisible();
  await expect(page.locator("article")).toContainText(expectedLyrics);
}

async function changeGroupLibraryRole(
  page: Page,
  server: E2EServer,
  library: string,
  groupName: string,
  role: "viewer" | "editor",
): Promise<void> {
  await gotoApp(page, server.localUrl);
  await openLibraryActions(page, library);
  await page.getByRole("menuitem", { name: "Access", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: `Access: ${library}` });
  const grant = drawer.getByRole("listitem").filter({ hasText: groupName });
  const editor = grant.getByRole("checkbox", {
    name: "Editor",
    exact: true,
  });
  const grantUpdated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/grants" &&
      response.request().method() === "PUT",
  );
  if (role === "editor") await editor.check();
  else await editor.uncheck();
  expect((await grantUpdated).status()).toBe(200);
  await expect(editor).toBeChecked({ checked: role === "editor" });
  if (role === "viewer")
    await expect(grant.getByRole("checkbox", { name: "Viewer" })).toBeChecked();
  await drawer
    .getByRole("button", { name: `Close Access: ${library}` })
    .click();
  await page
    .getByRole("dialog", { name: "Libraries" })
    .getByRole("button", { name: "Close Libraries" })
    .click();
}

interface PairedDevice {
  context: BrowserContext;
  page: Page;
  code: string;
}

async function createDisplayGroup(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<void> {
  await openAccessPage(page, server);
  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await page.getByPlaceholder("Display Group name", { exact: true }).fill(name);
  await page
    .getByRole("button", { name: "Create Display Group", exact: true })
    .click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

async function pairDeviceThroughDrawer(
  adminPage: Page,
  browser: Browser,
  server: E2EServer,
  options: {
    label: string;
    showSessionsOnDevice?: string;
    library?: string;
    castGroup?: string;
  },
): Promise<PairedDevice> {
  const redeemedSecrets: string[] = [];
  const redeemedStatuses: number[] = [];
  const trackRedemptionRequests = (context: BrowserContext) => {
    context.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/auth/clients/pair/redeem" &&
        request.method() === "POST"
      ) {
        const body = request.postDataJSON() as { secret?: unknown };
        if (typeof body.secret === "string") redeemedSecrets.push(body.secret);
      }
    });
    context.on("response", (response) => {
      if (
        new URL(response.url()).pathname === "/api/auth/clients/pair/redeem" &&
        response.request().method() === "POST"
      )
        redeemedStatuses.push(response.status());
    });
  };
  trackRedemptionRequests(adminPage.context());
  await openAccessPage(adminPage, server);
  await adminPage.getByRole("button", { name: "Devices", exact: true }).click();
  await adminPage
    .getByRole("button", { name: "Pair device", exact: true })
    .click();
  const drawer = adminPage.getByRole("dialog", { name: "Pair device" });
  await drawer.getByLabel(/Device (name|label)/iu).fill(options.label);

  if (options.showSessionsOnDevice) {
    await drawer
      .locator("label")
      .filter({ hasText: "Show sessions on this device" })
      .locator("select")
      .selectOption({ label: options.showSessionsOnDevice });
  }
  if (options.library) {
    await drawer
      .getByRole("combobox", { name: options.library, exact: true })
      .selectOption("viewer");
  }
  if (options.castGroup) {
    await drawer
      .locator("label")
      .filter({ hasText: options.castGroup })
      .getByRole("checkbox")
      .check();
  }

  await drawer.getByRole("button", { name: "Next", exact: true }).click();
  const pairingUrl = (
    await drawer
      .locator("code")
      .filter({ hasText: /\/join#c=/u })
      .textContent()
  )?.trim();
  if (!pairingUrl) throw new Error("Pairing link was not displayed");

  const context = await browser.newContext({ serviceWorkers: "allow" });
  try {
    trackRedemptionRequests(context);
    const devicePage = await context.newPage();
    const pairingUrlValue = new URL(pairingUrl);
    const pairingSecret = appLinkParams(pairingUrlValue.hash).get("c");
    if (!pairingSecret) throw new Error("Pairing link secret was not found");
    await gotoApp(devicePage, server.localUrl);
    await devicePage.waitForLoadState("networkidle");
    const timeOrigin = await devicePage.evaluate(() => performance.timeOrigin);
    const pairingPreview = await adminPage
      .context()
      .request.post(`${server.localUrl}/api/auth/clients/pair/preview`, {
        data: { secret: pairingSecret },
      });
    expect(pairingPreview.status()).toBe(200);
    const redeemedResponse = devicePage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/clients/pair/redeem" &&
        response.request().method() === "POST",
      { timeout: 10_000 },
    );
    await gotoApp(devicePage, pairingUrl);
    const redeemed = await redeemedResponse;
    expect(redeemed.status()).toBe(200);
    await expect(
      drawer.getByRole("status").filter({ hasText: "Connected:" }),
    ).toBeVisible({ timeout: 15_000 });
    expect(
      redeemedSecrets.filter((secret) => secret === pairingSecret),
      `Redeem response statuses: ${redeemedStatuses.join(", ")}`,
    ).toHaveLength(1);
    await expect(
      devicePage.getByRole("link", { name: "Continue", exact: true }),
    ).toBeVisible();
    expect(await devicePage.evaluate(() => performance.timeOrigin)).toBe(
      timeOrigin,
    );
    const code = (
      await devicePage
        .getByText(/Verification code:/u)
        .locator("strong")
        .textContent()
    )?.trim();
    expect(code).toBeTruthy();
    await expect(
      drawer.getByRole("status").filter({ hasText: "Connected:" }),
    ).toContainText(code!, { timeout: 15_000 });
    await expect(devicePage.getByText(/Verification code:/u)).toContainText(
      code!,
    );
    await devicePage
      .getByRole("link", { name: "Continue", exact: true })
      .click();
    if (options.showSessionsOnDevice) {
      await waitForAppUrl(devicePage, (url) => url.pathname === "/display");
      await expect(
        devicePage.getByRole("heading", { name: "Waiting for a session" }),
      ).toBeVisible();
    } else {
      await waitForAppUrl(devicePage, (url) => url.pathname === "/");
    }
    const invalidLinkPage = await context.newPage();
    await gotoApp(invalidLinkPage, server.localUrl);
    await gotoApp(
      invalidLinkPage,
      appUrl(server.localUrl, "/join", { c: "bad" }),
    );
    await expect(
      invalidLinkPage.getByRole("heading", { name: "Link unavailable" }),
    ).toBeVisible();
    expect(redeemedSecrets.filter((secret) => secret === "bad")).toHaveLength(
      1,
    );
    await invalidLinkPage.close();
    return { context, page: devicePage, code: code! };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function castDisplayGroup(
  page: Page,
  groupName: string,
  cast: boolean,
): Promise<void> {
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Share", exact: true }).click();
  const displaySection = page
    .getByRole("heading", { name: "Display Groups", exact: true })
    .locator("xpath=ancestor::section[1]");
  const groupRow = displaySection.locator("li").filter({ hasText: groupName });
  await groupRow
    .getByRole("button", {
      name: cast ? "Cast here" : "Uncast / Blank",
      exact: true,
    })
    .click();
  if (cast)
    await expect(groupRow.getByText("Casting", { exact: true })).toBeVisible();
  else
    await expect(groupRow.getByText("Casting", { exact: true })).toHaveCount(0);
}

async function confirmNextDialog(page: Page, action: () => Promise<void>) {
  const dialogPromise = page.waitForEvent("dialog");
  const actionPromise = action();
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe("confirm");
  await dialog.accept();
  await actionPromise;
}

test("admin bootstrap, sign-out, and sign-in update the menu", async ({
  anonymousServer,
  page,
}) => {
  const bootstrapUrl = anonymousServer.bootstrapUrl();
  expect(bootstrapUrl).toBeTruthy();
  const appOrigin = new URL(bootstrapUrl!).origin;
  await createAdminViaBootstrap(page, anonymousServer, {
    username: "common-admin",
    name: "Common Admin",
    password: "common-admin-password",
  });

  let menu = await openMoreMenu(page);
  await expect(menu).toContainText("Common Admin");
  await expect(
    menu.getByRole("button", { name: "Sign out", exact: true }),
  ).toBeVisible();
  await expect(
    menu.getByRole("link", { name: "Access", exact: true }),
  ).toBeVisible();

  const reloaded = page.waitForEvent("load");
  await menu.getByRole("button", { name: "Sign out", exact: true }).click();
  await reloaded;
  menu = await openMoreMenu(page);
  await expect(
    menu.getByRole("link", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(
    menu.getByRole("button", { name: "Sign out", exact: true }),
  ).toHaveCount(0);
  await expect(
    menu.getByRole("link", { name: "Access", exact: true }),
  ).toHaveCount(0);
  await expect(menu).toContainText("Guest");

  await signIn(page, appOrigin, "common-admin", "common-admin-password");
  await expect(
    page.getByRole("heading", { name: "Common Admin", exact: true }),
  ).toBeVisible();
  menu = await openMoreMenu(page);
  await expect(menu.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(
    menu.getByRole("link", { name: "Access", exact: true }),
  ).toBeVisible();
});

test("a Band invite grants library viewer access without edit or Access controls", async ({
  browser,
  page,
  server,
}) => {
  const library = "band-books";
  let member: MemberContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    await createBandLibrary(page, server, library);
    const inviteUrl = await createGroupInvite(
      page,
      server,
      "Band",
      "Band member invite",
    );
    member = await acceptGroupInvite(
      browser,
      inviteUrl,
      "band-member",
      "Band Member",
    );

    await openBandSong(member.page, server, library);
    await member.page
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expect(
      member.page.getByRole("link", { name: "Edit", exact: true }),
    ).toHaveCount(0);
    const menu = await openMoreMenu(member.page);
    await expect(
      menu.getByRole("link", { name: "Access", exact: true }),
    ).toHaveCount(0);
  } finally {
    await member?.context.close();
  }
});

test("upgrading and downgrading a Band group changes a member's song editing access", async ({
  browser,
  page,
  server,
}) => {
  const library = "band-editing";
  let member: MemberContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    await createBandLibrary(page, server, library);
    const inviteUrl = await createGroupInvite(
      page,
      server,
      "Band",
      "Band editor invite",
    );
    member = await acceptGroupInvite(
      browser,
      inviteUrl,
      "band-editor",
      "Band Editor",
    );

    await changeGroupLibraryRole(page, server, library, "Band", "editor");
    await member.page.reload();
    await openBandSong(member.page, server, library);
    await member.page
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    const edit = member.page.getByRole("link", { name: "Edit", exact: true });
    await expect(edit).toBeVisible();
    await edit.click();
    await expect(
      member.page.getByRole("textbox", { name: "Source" }),
    ).toHaveValue(/Band Hymn/u);
    const updatedSource =
      "{title: Band Hymn}\n{key: C}\n\n[C]Edited by the band\n";
    await member.page
      .getByRole("textbox", { name: "Source" })
      .fill(updatedSource);
    const savedSong = waitForAppUrl(
      member.page,
      (url) => url.pathname === `/lib/${library}/song/songs/band-hymn.cho`,
      { timeout: 15_000 },
    );
    await member.page
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await savedSong;
    await expect(member.page.getByText("Edited by the band")).toBeVisible();

    await changeGroupLibraryRole(page, server, library, "Band", "viewer");
    await member.page.reload();
    await openBandSong(member.page, server, library, "Edited by the band");
    await member.page
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expect(
      member.page.getByRole("link", { name: "Edit", exact: true }),
    ).toHaveCount(0);
  } finally {
    await member?.context.close();
  }
});

test("admins disable, re-enable, and delete users", async ({
  browser,
  page,
  server,
}) => {
  const username = "access-lifecycle-user";
  const displayName = "Access Lifecycle User";
  const userPassword = "access-lifecycle-password";
  let memberContext: BrowserContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    await addUserViaAccess(page, server, {
      username,
      name: displayName,
      password: userPassword,
    });
    memberContext = await browser.newContext();
    const member = await memberContext.newPage();
    await signIn(member, server.localUrl, username, userPassword);
    await expect(
      member.getByRole("heading", { name: displayName, exact: true }),
    ).toBeVisible();

    await openAccessPage(page, server);
    const userRow = () =>
      page.getByRole("listitem").filter({ hasText: displayName });
    await confirmNextDialog(page, () =>
      userRow().getByRole("button", { name: "Disable", exact: true }).click(),
    );
    await expect(
      userRow().getByRole("button", { name: "Enable", exact: true }),
    ).toBeVisible();
    await member.reload();
    await expect(
      member.getByRole("heading", { name: "Sign in with local account" }),
    ).toBeVisible();
    await signIn(member, server.localUrl, username, userPassword);
    await expect(member.getByRole("alert")).toHaveText(
      "Invalid username or password.",
    );

    await confirmNextDialog(page, () =>
      userRow().getByRole("button", { name: "Enable", exact: true }).click(),
    );
    await signIn(member, server.localUrl, username, userPassword);
    await expect(
      member.getByRole("heading", { name: displayName, exact: true }),
    ).toBeVisible();

    await confirmNextDialog(page, () =>
      userRow().getByRole("button", { name: "Delete", exact: true }).click(),
    );
    await expect(userRow()).toHaveCount(0);
    await member.reload();
    await expect(
      member.getByRole("heading", { name: "Sign in with local account" }),
    ).toBeVisible();
    await signIn(member, server.localUrl, username, userPassword);
    await expect(member.getByRole("alert")).toHaveText(
      "Invalid username or password.",
    );
  } finally {
    await memberContext?.close();
  }
});

test("changing a password keeps the current session, revokes another, and manages a PAT", async ({
  browser,
  page,
  server,
}) => {
  const username = "account-page-user";
  const displayName = "Account Page User";
  const oldPassword = "account-page-password";
  const newPassword = "account-page-new-password";
  let currentContext: BrowserContext | undefined;
  let otherContext: BrowserContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    await addUserViaAccess(page, server, {
      username,
      name: displayName,
      password: oldPassword,
    });
    currentContext = await browser.newContext();
    otherContext = await browser.newContext();
    const current = await currentContext.newPage();
    const other = await otherContext.newPage();
    await signIn(current, server.localUrl, username, oldPassword);
    await signIn(other, server.localUrl, username, oldPassword);
    await expect(
      current.getByRole("heading", { name: displayName, exact: true }),
    ).toBeVisible();
    await expect(
      other.getByRole("heading", { name: displayName, exact: true }),
    ).toBeVisible();

    await gotoApp(current, appUrl(server.localUrl, "/login", { manage: "1" }));
    await current.getByPlaceholder("Username", { exact: true }).fill(username);
    await current
      .getByPlaceholder("New password (min 8 chars)", { exact: true })
      .fill(newPassword);
    await current.getByRole("button", { name: "Save", exact: true }).click();
    await expect(current.getByRole("status")).toHaveText(
      "Local login updated.",
    );
    await expect(
      current.getByRole("heading", { name: displayName, exact: true }),
    ).toBeVisible();

    await other.reload();
    await expect(
      other.getByRole("heading", { name: "Sign in with local account" }),
    ).toBeVisible();

    const tokenLabel = "Band Git token";
    await current
      .getByPlaceholder("Token label (e.g. Laptop Git)")
      .fill(tokenLabel);
    await current.getByRole("button", { name: "Create token" }).click();
    const reveal = current.locator(".token-reveal");
    await expect(reveal).toBeVisible();
    const token = (await reveal.locator("code").textContent())?.trim() ?? "";
    expect(token).not.toBe("");
    const tokenRow = () =>
      current.getByRole("listitem").filter({ hasText: tokenLabel });
    await expect(tokenRow()).toBeVisible();
    await expect(current.getByText(token, { exact: true })).toHaveCount(1);

    await current.reload();
    await expect(reveal).toHaveCount(0);
    await expect(tokenRow()).toBeVisible();
    await tokenRow()
      .getByRole("button", { name: "Revoke", exact: true })
      .click();
    await expect(tokenRow()).toHaveCount(0);
    await expect(
      current.getByText("No active tokens.", { exact: true }),
    ).toBeVisible();
  } finally {
    await currentContext?.close();
    await otherContext?.close();
  }
});

test("a follower Guest QR follows the live song and loses access when paused", async ({
  browser,
  page,
  server,
}) => {
  let guestContext: BrowserContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    const roomId = await startSession(
      page,
      server,
      "Guest follower lifecycle",
      server.localUrl,
      "e2e.setlist.musicociel",
      "Amazing Grace",
    );
    await openSessionPanel(page);
    await page.getByRole("tab", { name: "Songs", exact: true }).click();
    const originalPlanSize = await page.locator(".plan-row").count();
    await addSongToSessionPlan(page, "Swing Low");
    await addSongToSessionPlan(page, "Be Thou My Vision");
    await expect(page.locator(".plan-row")).toHaveCount(originalPlanSize + 2);

    const { pass, share } = await createGuestPassFromUi(page, {
      label: "Follower Guest QR",
      role: "follower",
    });
    expect(pass.grants).toEqual([
      { scope: `session:${roomId}`, roles: ["follower"] },
    ]);
    guestContext = await browser.newContext({ serviceWorkers: "allow" });
    const guest = await joinSession(
      guestContext,
      server,
      pass.secret,
      "Guest follower",
    );
    const hostSong = page.locator(".session-topbar h1");
    const guestSong = guest.locator(".session-topbar h1");
    await expect(
      guest.getByRole("button", { name: "Following" }),
    ).toBeVisible();
    await expect(guestSong).toHaveText("Amazing Grace");
    await expect(hostSong).toHaveText("Amazing Grace");
    await expect(
      guest.getByRole("button", { name: "Make current", exact: true }),
    ).toHaveCount(0);
    await expect(
      guest.getByRole("button", { name: "Next slide", exact: true }),
    ).toHaveCount(0);
    await expect(
      guest.getByRole("button", { name: "Previous slide", exact: true }),
    ).toHaveCount(0);

    await share.getByRole("tab", { name: "Songs", exact: true }).click();
    const nextSong = page.locator(".plan-row").nth(1);
    await nextSong.getByRole("button", { name: "Make current" }).click();
    await expect(hostSong).toHaveText("Be Thou My Vision");
    await expect(guestSong).toHaveText("Be Thou My Vision");

    await share.getByRole("tab", { name: "Share", exact: true }).click();
    const passCard = share
      .locator("li")
      .filter({ has: page.getByText("Follower Guest QR", { exact: true }) });
    const paused = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/auth/passes/${pass.id}` &&
        response.request().method() === "PATCH",
    );
    await passCard.getByRole("button", { name: "Pause", exact: true }).click();
    expect((await paused).status()).toBe(200);
    await expect(passCard.getByText("Paused", { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        guest.evaluate(async (id) => {
          const response = await fetch("/api/sessions", { cache: "no-store" });
          const sessions = (await response.json()) as Array<{ id: string }>;
          return sessions.some((session) => session.id === id);
        }, roomId),
      )
      .toBe(false);
  } finally {
    await guestContext?.close();
  }
});

test("a pairing token can be redeemed through the API", async ({
  browser,
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  const pairingResponse = await page
    .context()
    .request.post(`${server.localUrl}/api/auth/clients/pair`, {
      data: {
        label: "Direct API pairing",
        grants: [],
        groups: [],
      },
    });
  expect(pairingResponse.status()).toBe(201);
  const { pairing } = (await pairingResponse.json()) as {
    pairing: { secret: string };
  };

  const deviceContext = await browser.newContext();
  try {
    const redeemed = await deviceContext.request.post(
      `${server.localUrl}/api/auth/clients/pair/redeem`,
      { data: { secret: pairing.secret } },
    );
    expect(redeemed.status()).toBe(200);
  } finally {
    await deviceContext.close();
  }
});

test("a paired display follows a cast session and returns to idle when uncast", async ({
  browser,
  page,
  server,
}) => {
  let display: PairedDevice | undefined;
  try {
    await authenticateAsAdmin(page, server);
    await createDisplayGroup(page, server, "Main Stage");
    display = await pairDeviceThroughDrawer(page, browser, server, {
      label: "Main Stage display",
      showSessionsOnDevice: "Main Stage",
    });
    await startSession(page, server, "Main Stage live session");

    await castDisplayGroup(page, "Main Stage", true);
    await expect(
      display.page.locator(".projector-screen .song-line").first(),
    ).toBeVisible({ timeout: 15_000 });
    await castDisplayGroup(page, "Main Stage", false);
    await expect(
      display.page.getByRole("heading", { name: "Waiting for a session" }),
    ).toBeVisible({ timeout: 15_000 });
  } finally {
    await display?.context.close();
  }
});

test("a paired device with cast access can operate a live session but not manage it", async ({
  browser,
  page,
  server,
}) => {
  let device: PairedDevice | undefined;
  try {
    await authenticateAsAdmin(page, server);
    await createDisplayGroup(page, server, "Booth Stage");
    device = await pairDeviceThroughDrawer(page, browser, server, {
      label: "Booth device",
      library: "e2e",
      castGroup: "Booth Stage",
    });
    const librarySong = device.page.getByRole("link", {
      name: "Amazing Grace",
      exact: true,
    });
    await expect(librarySong).toBeVisible();
    await expect(librarySong).toHaveAttribute("href", /\/lib\/e2e\//u);

    const roomId = await startSession(page, server, "Booth operator session");
    await castDisplayGroup(page, "Booth Stage", true);
    await device.page.reload();
    const sessionLink = device.page.getByRole("link", {
      name: /Amazing Grace.*Join session/u,
    });
    await expect(sessionLink).toBeVisible();
    await sessionLink.click();
    await waitForConnection(device.page, true);
    await waitForCurrentSong(device.page, "Amazing Grace");

    const hostSong = page.locator(".session-topbar h1");
    await openSessionPanel(device.page);
    await device.page.getByRole("tab", { name: "Songs", exact: true }).click();
    const planRows = device.page.locator(".plan-row");
    const nextSong = planRows.nth(1);
    await nextSong.getByRole("button", { name: "Make current" }).click();
    await expect(hostSong).toHaveText("Be Thou My Vision");
    await expect(device.page.locator(".session-topbar h1")).toHaveText(
      "Be Thou My Vision",
    );

    const hostLiveSection = page.locator(
      ".session-song .song-section[aria-current='true']",
    );
    await expect(
      device.page.getByRole("button", { name: "End session", exact: true }),
    ).toHaveCount(0);
    await expect(
      device.page.getByRole("tab", { name: "People", exact: true }),
    ).toHaveCount(0);
    await expect(
      device.page.getByRole("tab", { name: "Share", exact: true }),
    ).toHaveCount(0);
    await closeSessionPanel(device.page);
    const nextSection = device.page.getByRole("button", {
      name: "Select section Verse 2",
      exact: true,
    });
    const nextSectionId = await nextSection.getAttribute("id");
    await nextSection.click();
    await expect(hostLiveSection).toHaveAttribute("id", nextSectionId ?? "");

    const menu = await openMoreMenu(device.page);
    await expect(
      menu.getByRole("link", { name: "Access", exact: true }),
    ).toHaveCount(0);

    await castDisplayGroup(page, "Booth Stage", false);
    await expect
      .poll(() =>
        device!.page.evaluate(async (id) => {
          const response = await fetch("/api/sessions", { cache: "no-store" });
          const sessions = (await response.json()) as Array<{ id: string }>;
          return sessions.some((session) => session.id === id);
        }, roomId),
      )
      .toBe(false);
    await expect(device.page.locator(".session-topbar")).toHaveCount(0);
    await expect(device.page.getByRole("heading")).toBeVisible();
  } finally {
    await device?.context.close();
  }
});

test("a paired device can remove itself from the More menu", async ({
  browser,
  page,
  server,
}) => {
  let device: PairedDevice | undefined;
  try {
    await authenticateAsAdmin(page, server);
    device = await pairDeviceThroughDrawer(page, browser, server, {
      label: "Self-removing device",
    });
    let menu = await openMoreMenu(device.page);
    await expect(menu).toContainText("Paired: Self-removing device");
    const revoked = device.page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/client" &&
        response.request().method() === "DELETE",
    );
    await menu
      .getByRole("button", { name: "Remove this device", exact: true })
      .click();
    expect((await revoked).status()).toBe(204);
    menu = await openMoreMenu(device.page);
    await expect(
      menu.getByRole("link", { name: "Sign in", exact: true }),
    ).toBeVisible();
    await expect(menu).not.toContainText("Paired:");
    await expect(
      menu.getByRole("button", { name: "Remove this device", exact: true }),
    ).toHaveCount(0);
  } finally {
    await device?.context.close();
  }
});
