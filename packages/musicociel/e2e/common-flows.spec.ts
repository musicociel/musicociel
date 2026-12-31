import type { Browser, BrowserContext, Page } from "@playwright/test";
import { expect, test, type E2EServer } from "./fixtures.js";
import {
  appUrl,
  appHref,
  addSongToSessionPlan,
  addUserViaAccess,
  answerConfirmDialog,
  authenticateAsAdmin,
  closeSessionPanel,
  createAdminViaBootstrap,
  createGuestPassFromUi,
  joinSession,
  openMoreMenu,
  openSessionPanel,
  submitSignIn,
  signIn,
  startSession,
  waitForConnection,
  waitForCurrentSong,
  gotoApp,
  waitForAppUrl,
  openSessionActivity,
  closeSessionActivity,
} from "./helpers.js";

const localPassword = "common-flow-password";

async function authApi<T = unknown>(
  page: Page,
  server: E2EServer,
  method: string,
  path: string,
  data?: unknown,
): Promise<T> {
  await server.authenticateContext(page.context());
  const response = await page
    .context()
    .request.fetch(`${server.localUrl}/api/auth${path}`, {
      method,
      ...(data === undefined ? {} : { data }),
    });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  if (response.status() === 204) return undefined as T;
  return (await response.json()) as T;
}

async function groupIdByName(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<string> {
  const pageData = await authApi<{
    items: Array<{ id: string; name: string }>;
  }>(page, server, "GET", `/groups?q=${encodeURIComponent(name)}&limit=20`);
  const group = pageData.items.find((item) => item.name === name);
  if (!group) throw new Error(`Group not found: ${name}`);
  return group.id;
}

interface MemberContext {
  context: BrowserContext;
  page: Page;
}

async function createGroup(page: Page, server: E2EServer): Promise<void> {
  await authApi(page, server, "POST", "/groups", { name: "Band" });
}

async function createLibrary(page: Page, name: string): Promise<string> {
  await page
    .getByRole("button", { name: "Add a library", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add a library" });
  await dialog.getByLabel("Library name", { exact: true }).fill(name);
  await dialog
    .getByRole("button", { name: "Create library", exact: true })
    .click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return await page.evaluate(async (libraryName) => {
    const libraries = (await (
      await fetch("/api/libraries", { cache: "no-store" })
    ).json()) as Array<{ id: string; name: string }>;
    return libraries.find((library) => library.name === libraryName)!.id;
  }, name);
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
  const groupId = await groupIdByName(page, server, groupName);
  await authApi(page, server, "PUT", "/grants", {
    subject: `group:${groupId}`,
    scope: `library:${library}`,
    roles: ["viewer"],
  });
}

async function createBandLibrary(
  page: Page,
  server: E2EServer,
  library: string,
): Promise<string> {
  await createGroup(page, server);
  await gotoApp(page, server.localUrl);
  const libraryId = await createLibrary(page, library);
  await seedBandSong(page, server, libraryId);
  await grantGroupLibraryViewer(page, server, libraryId, "Band");
  return libraryId;
}

async function createGroupInvite(
  page: Page,
  server: E2EServer,
  groupName: string,
  label: string,
): Promise<string> {
  const groupId = await groupIdByName(page, server, groupName);
  const result = await authApi<{ invite: { secret?: string } }>(
    page,
    server,
    "POST",
    "/invites",
    {
      label,
      groups: [groupId],
      grants: [{ scope: "auth", roles: ["localPassword"] }],
    },
  );
  if (!result.invite.secret) throw new Error("Invite secret was not returned");
  return `${server.localUrl}/auth/join?i=${encodeURIComponent(result.invite.secret)}`;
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
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page
    .locator("form")
    .getByRole("button", { name: "Create an account", exact: true })
    .click();
  await expect(
    page.getByText("Access granted.", { exact: true }),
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
  await gotoApp(page, appUrl(server.localUrl, `/lib/${library}/songs`));
  const songLink = page.getByRole("link", {
    name: /band-hymn\.cho/u,
  });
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
  const groupId = await groupIdByName(page, server, groupName);
  await authApi(page, server, "PUT", "/grants", {
    subject: `group:${groupId}`,
    scope: `library:${library}`,
    roles: role === "editor" ? ["editor"] : ["viewer"],
  });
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
): Promise<string> {
  await server.authenticateContext(page.context());
  const response = await page
    .context()
    .request.post(`${server.localUrl}/api/display-groups`, { data: { name } });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { displayGroup: { id: string } };
  return body.displayGroup.id;
}

async function displayGroupIdByName(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<string> {
  await server.authenticateContext(page.context());
  const response = await page
    .context()
    .request.get(`${server.localUrl}/api/display-groups`);
  expect(response.status()).toBe(200);
  const groups = (await response.json()) as Array<{ id: string; name: string }>;
  const group = groups.find((item) => item.name === name);
  if (!group) throw new Error(`Display Group not found: ${name}`);
  return group.id;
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
        new URL(request.url()).pathname === "/api/auth/devices/pair/redeem" &&
        request.method() === "POST"
      ) {
        const body = request.postDataJSON() as { secret?: unknown };
        if (typeof body.secret === "string") redeemedSecrets.push(body.secret);
      }
    });
    context.on("response", (response) => {
      if (
        new URL(response.url()).pathname === "/api/auth/devices/pair/redeem" &&
        response.request().method() === "POST"
      )
        redeemedStatuses.push(response.status());
    });
  };
  trackRedemptionRequests(adminPage.context());

  const grants: Array<{ scope: string; roles: string[] }> = [];
  if (options.library)
    grants.push({ scope: `library:${options.library}`, roles: ["viewer"] });
  if (options.castGroup) {
    const groupId = await displayGroupIdByName(
      adminPage,
      server,
      options.castGroup,
    );
    grants.push({ scope: `displayGroup:${groupId}`, roles: ["cast"] });
  }
  const displayGroupId = options.showSessionsOnDevice
    ? await displayGroupIdByName(
        adminPage,
        server,
        options.showSessionsOnDevice,
      )
    : undefined;
  const result = await authApi<{ pairing: { secret?: string } }>(
    adminPage,
    server,
    "POST",
    "/devices/pair",
    {
      label: options.label,
      grants,
      groups: [],
    },
  );
  if (!result.pairing.secret)
    throw new Error("Pairing secret was not returned");
  const pairingUrl = `${server.localUrl}/auth/join?c=${encodeURIComponent(result.pairing.secret)}`;

  const context = await browser.newContext({ serviceWorkers: "allow" });
  try {
    trackRedemptionRequests(context);
    const devicePage = await context.newPage();
    const pairingSecret = result.pairing.secret;
    await gotoApp(devicePage, server.localUrl);
    await devicePage.waitForLoadState("networkidle");
    const pairingPreview = await adminPage
      .context()
      .request.post(`${server.localUrl}/api/auth/devices/pair/preview`, {
        data: { secret: pairingSecret },
      });
    expect(pairingPreview.status()).toBe(200);
    const redeemedResponse = devicePage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/devices/pair/redeem" &&
        response.request().method() === "POST",
      { timeout: 10_000 },
    );
    await gotoApp(devicePage, pairingUrl);
    const redeemed = await redeemedResponse;
    expect(redeemed.status()).toBe(200);
    if (displayGroupId) {
      const redeemedBody = (await redeemed.json()) as {
        device?: { id?: string };
      };
      expect(redeemedBody.device?.id).toBeTruthy();
      const assignResponse = await adminPage
        .context()
        .request.patch(
          `${server.localUrl}/api/display-groups/${encodeURIComponent(displayGroupId)}`,
          { data: { displayClientIds: [redeemedBody.device!.id] } },
        );
      expect(assignResponse.status()).toBe(200);
    }
    expect(
      redeemedSecrets.filter((secret) => secret === pairingSecret),
      `Redeem response statuses: ${redeemedStatuses.join(", ")}`,
    ).toHaveLength(1);
    await expect(
      devicePage.getByRole("link", { name: "Continue", exact: true }),
    ).toBeVisible();
    const code = (
      await devicePage
        .getByText(/Verification code/u)
        .locator("strong")
        .textContent()
    )?.trim();
    expect(code).toBeTruthy();
    await devicePage
      .getByRole("link", { name: "Continue", exact: true })
      .click();
    await waitForAppUrl(devicePage, (url) => url.pathname === "/");
    if (options.showSessionsOnDevice) {
      await gotoApp(devicePage, `${server.localUrl}/#/display`);
      await expect(
        devicePage.getByRole("heading", { name: "Waiting for a session" }),
      ).toBeVisible();
    }
    const invalidLinkPage = await context.newPage();
    await gotoApp(invalidLinkPage, server.localUrl);
    await gotoApp(invalidLinkPage, `${server.localUrl}/auth/join?c=bad`);
    await expect(
      invalidLinkPage.getByText("This access link is invalid or expired.", {
        exact: true,
      }),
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
  await openSessionActivity(page);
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
  await closeSessionActivity(page);
}

async function expectSignedInAs(page: Page, name: string): Promise<void> {
  const menu = await openMoreMenu(page);
  await expect(menu).toContainText(name);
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
  await expectSignedInAs(page, "Common Admin");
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
  const libraryName = "band-books";
  let member: MemberContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    const library = await createBandLibrary(page, server, libraryName);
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
    const menu = await openMoreMenu(member.page);
    await expect(
      menu.getByRole("link", { name: "Edit song", exact: true }),
    ).toHaveCount(0);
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
  const libraryName = "band-editing";
  let member: MemberContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    const library = await createBandLibrary(page, server, libraryName);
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
    const menu = await openMoreMenu(member.page);
    const edit = menu.getByRole("link", { name: "Edit song", exact: true });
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
    const viewerMenu = await openMoreMenu(member.page);
    await expect(
      viewerMenu.getByRole("link", { name: "Edit song", exact: true }),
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
    const userId = await addUserViaAccess(page, server, {
      username,
      name: displayName,
      password: userPassword,
    });
    memberContext = await browser.newContext();
    const member = await memberContext.newPage();
    await signIn(member, server.localUrl, username, userPassword);
    await expectSignedInAs(member, displayName);

    await gotoApp(page, `${server.localUrl}/auth/users/${userId}`);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Resume", exact: true }),
    ).toBeVisible();
    await member.reload();
    await submitSignIn(member, server.localUrl, username, userPassword);
    await expect(member.getByRole("alert")).toHaveText(
      "Incorrect username or password.",
    );

    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await signIn(member, server.localUrl, username, userPassword);
    await expectSignedInAs(member, displayName);

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await answerConfirmDialog(page, "Delete", "Delete");
    await expect(page).toHaveURL(/\/auth\/?users$/u);
    await expect(page.getByText(displayName, { exact: true })).toHaveCount(0);
    await member.reload();
    await submitSignIn(member, server.localUrl, username, userPassword);
    await expect(member.getByRole("alert")).toHaveText(
      "Incorrect username or password.",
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
    const userId = await addUserViaAccess(page, server, {
      username,
      name: displayName,
      password: oldPassword,
    });
    await authApi(page, server, "PUT", "/grants", {
      subject: `user:${userId}`,
      scope: "library:e2e",
      roles: ["viewer"],
    });
    currentContext = await browser.newContext();
    otherContext = await browser.newContext();
    const current = await currentContext.newPage();
    const other = await otherContext.newPage();
    await signIn(current, server.localUrl, username, oldPassword);
    await signIn(other, server.localUrl, username, oldPassword);
    await expectSignedInAs(current, displayName);
    await expectSignedInAs(other, displayName);

    await gotoApp(current, `${server.localUrl}/auth/account`);
    await current.getByLabel("Username", { exact: true }).fill(username);
    await current.getByLabel("New password", { exact: true }).fill(newPassword);
    await current
      .getByLabel("Confirm password", { exact: true })
      .fill(newPassword);
    await current
      .getByRole("button", { name: "Save password", exact: true })
      .click();
    await expect(current.getByRole("status").last()).toContainText(
      "Access granted.",
    );
    await expect(
      current.getByText(`Signed in as ${displayName}`, { exact: true }),
    ).toBeVisible();

    await other.reload();
    const otherMenu = await openMoreMenu(other);
    await expect(
      otherMenu.getByRole("link", { name: "Sign in", exact: true }),
    ).toBeVisible();

    const tokenLabel = "Band Git token";
    await current
      .getByRole("button", { name: "Create token", exact: true })
      .click();
    await current.getByLabel("Token label", { exact: true }).fill(tokenLabel);
    const tokenForm = current.locator("form").filter({
      has: current.getByLabel("Token label", { exact: true }),
    });
    await tokenForm
      .getByRole("button", { name: "Create", exact: true })
      .click();
    const reveal = current
      .getByRole("status")
      .filter({ hasText: "Copy it now" });
    await expect(reveal).toBeVisible();
    const token = await reveal.locator("input").inputValue();
    expect(token).not.toBe("");
    const tokenRow = () =>
      current.getByRole("listitem").filter({ hasText: tokenLabel });
    await expect(tokenRow()).toBeVisible();
    await expect(reveal.locator("input")).toHaveValue(token);

    await current.reload();
    await expect(reveal).toHaveCount(0);
    await expect(tokenRow()).toBeVisible();
    await tokenRow()
      .getByRole("button", { name: "Revoke", exact: true })
      .click();
    await expect(tokenRow()).toHaveCount(0);
    await expect(
      current.getByText("No personal access token", { exact: true }),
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
    const originalPlanSize = await page.locator(".plan-row").count();
    await addSongToSessionPlan(page, "Swing Low");
    await addSongToSessionPlan(page, "Be Thou My Vision");
    await expect(page.locator(".plan-row")).toHaveCount(originalPlanSize + 2);

    const sessionUrl = page.url();
    const { pass } = await createGuestPassFromUi(page, {
      label: "Follower Guest QR",
      role: "follower",
    });
    await page.goto(sessionUrl, { waitUntil: "domcontentloaded" });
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

    await openSessionPanel(page);
    const nextSong = page.locator(".plan-row").nth(1);
    await nextSong.getByRole("button", { name: "Make current" }).click();
    await expect(hostSong).toHaveText("Be Thou My Vision");
    await expect(guestSong).toHaveText("Be Thou My Vision");

    await gotoApp(
      page,
      `${server.localUrl}/auth/temporary-access/${encodeURIComponent(pass.id)}`,
    );
    const share = page.getByRole("main");
    const paused = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/auth/passes/${pass.id}` &&
        response.request().method() === "PATCH",
    );
    await share.getByRole("button", { name: "Pause", exact: true }).click();
    expect((await paused).status()).toBe(200);
    await expect(share.getByText("Paused", { exact: true })).toBeVisible();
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
    .request.post(`${server.localUrl}/api/auth/devices/pair`, {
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
      `${server.localUrl}/api/auth/devices/pair/redeem`,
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
    await gotoApp(device.page, appUrl(server.localUrl, "/lib/e2e"));
    const librarySong = device.page.getByRole("link", {
      name: /amazing-grace\.cho/u,
    });
    await expect(librarySong).toBeVisible();
    await expect(librarySong).toHaveAttribute("href", /\/lib\/e2e\//u);

    const roomId = await startSession(page, server, "Booth operator session");
    await castDisplayGroup(page, "Booth Stage", true);
    await gotoApp(device.page, server.localUrl);

    const sessionLink = device.page.getByRole("link", {
      name: /Amazing Grace.*Join session/u,
    });
    await expect(sessionLink).toBeVisible();
    await sessionLink.click();
    await waitForConnection(device.page, true);
    await waitForCurrentSong(device.page, "Amazing Grace");

    const hostSong = page.locator(".session-topbar h1");
    await openSessionPanel(device.page);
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
      device.page.getByRole("button", {
        name: "Displays & participants",
        exact: true,
      }),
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
        new URL(response.url()).pathname === "/api/auth/device" &&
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
