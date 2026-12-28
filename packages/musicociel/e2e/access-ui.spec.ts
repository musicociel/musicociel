import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.js";
import {
  appUrl,
  openAccessPage,
  selectSubjectByName,
  gotoApp,
} from "./helpers.js";

const screenshots = process.env.MUSICOCIEL_UI_SHOTS;

async function capture(page: import("@playwright/test").Page, name: string) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name) });
}

test("named access management, pagination, and device pairing", async ({
  browser,
  page,
  server,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openAccessPage(page, server);

  await page.getByRole("button", { name: "Add user", exact: true }).click();
  const userDrawer = page.getByRole("dialog", { name: "Add a user" });
  await userDrawer.getByLabel("Username").fill("access-owner");
  await userDrawer.getByLabel("Display name").fill("Access Owner");
  await userDrawer
    .getByLabel("Password (optional)")
    .fill("access-owner-password");
  await userDrawer.getByRole("button", { name: "Add user" }).click();
  await expect(userDrawer).toHaveCount(0);
  const ownerUsers = (await (
    await page.request.get(
      `${server.localUrl}/api/auth/users?q=Access%20Owner&limit=10`,
    )
  ).json()) as { items: Array<{ id: string; name: string }> };
  const owner = ownerUsers.items.find((user) => user.name === "Access Owner");
  expect(owner).toBeDefined();

  await page.getByRole("button", { name: "Groups", exact: true }).click();
  await page
    .getByPlaceholder("Group name", { exact: true })
    .fill("Access Team");
  await page.getByRole("button", { name: "Create group" }).click();
  const groupResponse = await page.request.get(
    `${server.localUrl}/api/auth/groups?q=Access%20Team&limit=10`,
  );
  const groups = (await groupResponse.json()) as {
    items: Array<{ id: string; name: string; members: string[] }>;
  };
  const group = groups.items.find((item) => item.name === "Access Team");
  expect(group).toBeDefined();
  const groupRow = page.locator("article").filter({ hasText: "Access Team" });
  await groupRow.getByRole("button", { name: "Members" }).click();
  const memberPicker = page.getByPlaceholder("Add a person or device", {
    exact: true,
  });
  await memberPicker.fill("Access Owner");
  await expect(
    page.getByRole("option").filter({ hasText: "Access Owner" }),
  ).toBeVisible();
  await capture(page, "subject-picker-open-1280x800.png");
  await page.getByRole("option").filter({ hasText: "Access Owner" }).click();
  await expect(
    groupRow.getByText("Access Owner", { exact: true }),
  ).toBeVisible();

  const userCreated = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: `user:${owner!.id}`,
        scope: "library:e2e",
        roles: ["owner"],
      },
    },
  );
  expect(userCreated.status()).toBe(200);
  const usersPage = (await (
    await page.request.get(`${server.localUrl}/api/auth/users?limit=200`)
  ).json()) as {
    items: Array<{ id: string; name: string; localUsername?: string }>;
  };
  const admin = usersPage.items.find((user) => user.localUsername === "admin");
  expect(admin).toBeDefined();
  const adminLibraryAccess = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: `user:${admin!.id}`,
        scope: "library:e2e",
        roles: ["viewer"],
      },
    },
  );
  expect(adminLibraryAccess.status()).toBe(200);

  for (let index = 0; index < 60; index += 1) {
    const response = await page.request.post(
      `${server.localUrl}/api/auth/users`,
      {
        data: {
          username: `access-page-${String(index).padStart(2, "0")}`,
          name: `Access Page User ${String(index).padStart(2, "0")}`,
          password: "access-page-password",
        },
      },
    );
    expect(response.status()).toBe(201);
  }

  await page.getByRole("button", { name: "Users", exact: true }).click();
  await expect(
    page.getByText("Showing 50 of 62", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(
    page.getByText("Showing 62 of 62", { exact: true }),
  ).toBeVisible();
  const adminRow = page.getByRole("listitem").filter({ hasText: admin!.name });
  await expect(adminRow.getByText("Admin", { exact: true })).toBeVisible();
  const ownerRow = page
    .getByRole("listitem")
    .filter({ hasText: "Access Owner" });
  await expect(ownerRow.getByText("Admin", { exact: true })).toHaveCount(0);

  const userSearch = page.getByPlaceholder("Search users", { exact: true });
  await expect(userSearch).toBeVisible();
  expect((await userSearch.boundingBox())?.width ?? 0).toBeGreaterThan(100);
  await userSearch.fill("Access Page User 59");
  await expect(
    page.getByText("Access Page User 59", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Access Page User 58" }),
  ).toHaveCount(0);

  const editorUserRow = page
    .getByRole("listitem")
    .filter({ hasText: "Access Page User 59" });
  await editorUserRow
    .getByRole("button", { name: "Access", exact: true })
    .click();
  await expect(page).toHaveURL(/\/devices\/users\/[^/]+/u);
  const userPage = page.getByRole("main");
  const editorScope = userPage.locator("select");
  await expect(editorScope).toHaveValue("server");
  await editorScope.selectOption("library:e2e");
  await userPage.getByRole("checkbox", { name: "Editor" }).check();
  const editorGrantResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/grants" &&
      response.request().method() === "PUT",
  );
  await userPage.getByRole("button", { name: "Save", exact: true }).click();
  expect((await editorGrantResponse).status()).toBe(200);
  const editorUserPage = (await (
    await page.request.get(
      `${server.localUrl}/api/auth/users?q=Access%20Page%20User%2059&limit=10`,
    )
  ).json()) as { items: Array<{ id: string }> };
  const editorUser = editorUserPage.items[0];
  expect(editorUser).toBeDefined();
  const editorGrants = (await (
    await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`user:${editorUser!.id}`)}`,
    )
  ).json()) as { grants: Array<{ scope: string; roles: string[] }> };
  expect(editorGrants.grants).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        scope: "library:e2e",
        roles: ["editor"],
      }),
    ]),
  );
  await page.goBack();
  await page.getByPlaceholder("Search users", { exact: true }).fill("");

  for (const [width, height, suffix] of [
    [1280, 800, "1280x800"],
    [390, 844, "390x844"],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.getByRole("button", { name: "Users", exact: true }).click();
    await capture(page, `access-users-${suffix}.png`);
    await page.getByRole("button", { name: "Groups", exact: true }).click();
    await capture(page, `access-groups-${suffix}.png`);
    await page.getByRole("button", { name: "Invites", exact: true }).click();
    await capture(page, `access-invites-${suffix}.png`);
    await page.getByRole("button", { name: "Devices", exact: true }).click();
    await capture(page, `access-devices-${suffix}.png`);
  }

  await page.getByRole("button", { name: "Groups", exact: true }).click();
  await groupRow.getByRole("button", { name: "Members" }).click();
  await page
    .getByPlaceholder("Add a person or device", { exact: true })
    .fill("Access Page User 59");
  await expect(
    page.getByRole("option").filter({ hasText: "Access Page User 59" }),
  ).toBeVisible();
  await capture(page, "subject-picker-open-390x844.png");
  await page
    .getByRole("option")
    .filter({ hasText: "Access Page User 59" })
    .click();

  await page.getByRole("button", { name: "Invites", exact: true }).click();
  await page.getByRole("button", { name: "New invite" }).click();
  const inviteDrawer = page.getByRole("dialog", { name: "New invite" });
  await inviteDrawer.getByLabel("Invite label").fill("Access UI invite");
  await selectSubjectByName(page, "Find a group", "Access Team");
  await inviteDrawer.getByRole("button", { name: "Create invite" }).click();
  await expect(
    inviteDrawer.getByRole("img", { name: "Invite QR code" }),
  ).toBeVisible();
  await inviteDrawer.getByRole("button", { name: "Close" }).first().click();

  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await page
    .getByPlaceholder("Display Group name", { exact: true })
    .fill("Main Stage");
  await page.getByRole("button", { name: "Create Display Group" }).click();
  await expect(page.getByText("Main Stage", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pair device", exact: true }).click();
  const pairingDrawer = page.getByRole("dialog", { name: "Pair device" });
  await pairingDrawer.getByLabel(/Device (name|label)/iu).fill("Access device");
  await pairingDrawer
    .getByRole("combobox", { name: "e2e", exact: true })
    .selectOption("viewer");
  await page.setViewportSize({ width: 1280, height: 800 });
  await capture(page, "device-pairing-1280x800.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "device-pairing-390x844.png");
  await page.setViewportSize({ width: 1280, height: 800 });
  await pairingDrawer.getByRole("button", { name: "Next" }).click();
  const pairingUrl = await pairingDrawer
    .locator("code")
    .filter({ hasText: "/join#c=" })
    .textContent();
  expect(pairingUrl).toBeTruthy();

  const deviceContext = await browser.newContext({ serviceWorkers: "allow" });
  try {
    const devicePage = await deviceContext.newPage();
    const redeemedResponse = devicePage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/clients/pair/redeem" &&
        response.request().method() === "POST",
    );
    await gotoApp(devicePage, pairingUrl!.trim());
    const continueLink = devicePage.getByRole("link", {
      name: "Continue",
      exact: true,
    });
    await expect(continueLink).toBeVisible();
    await continueLink.click();
    expect((await redeemedResponse).status()).toBe(200);
    await expect(
      pairingDrawer.getByRole("status").filter({ hasText: "Connected:" }),
    ).toBeVisible({ timeout: 10_000 });
  } finally {
    await deviceContext.close();
  }

  const clientPage = (await (
    await page.request.get(`${server.localUrl}/api/auth/clients?limit=200`)
  ).json()) as {
    items: Array<{ client: { id: string; label: string } }>;
  };
  const device = clientPage.items.find(
    (item) => item.client.label === "Access device",
  );
  expect(device).toBeDefined();
  await pairingDrawer.getByRole("button", { name: "Close" }).first().click();
  const addDisplaySelect = page.getByLabel("Add display", { exact: true });
  await expect(
    addDisplaySelect.locator("option").filter({ hasText: "Access device" }),
  ).toHaveCount(1);
  const deviceCard = page
    .locator("article")
    .filter({ hasText: "Access device" })
    .first();
  await expect(deviceCard.getByText("Screen", { exact: true })).toHaveCount(0);
  await addDisplaySelect.selectOption(device!.client.id);
  const displayGroupRow = page
    .getByRole("listitem")
    .filter({ hasText: "Main Stage" })
    .last();
  await displayGroupRow
    .getByRole("button", { name: "Add display", exact: true })
    .click();
  await expect(deviceCard.getByText("Screen", { exact: true })).toBeVisible();
  await displayGroupRow
    .getByRole("button", { name: /Remove Access device/u })
    .click();
  await expect(deviceCard.getByText("Screen", { exact: true })).toHaveCount(0);
  const deviceGrants = (await (
    await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`client:${device!.client.id}`)}`,
    )
  ).json()) as { grants: Array<{ scope: string; roles: string[] }> };
  expect(deviceGrants.grants).toContainEqual({
    scope: "library:e2e",
    roles: ["viewer"],
  });

  for (const [width, height, suffix] of [
    [1280, 800, "1280x800"],
    [390, 844, "390x844"],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const [tab, file] of [
      ["Users", "users"],
      ["Groups", "groups"],
      ["Invites", "invites"],
      ["Devices", "devices"],
    ] as const) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      if (tab === "Users") {
        await expect(
          page.getByText("Access Owner", { exact: true }),
        ).toBeVisible();
      } else if (tab === "Groups") {
        await expect(
          page.getByText("Access Team", { exact: true }),
        ).toBeVisible();
      } else if (tab === "Invites") {
        await expect(
          page.getByText("Access UI invite", { exact: true }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByText("Main Stage", { exact: true }),
        ).toBeVisible();
        const deviceCard = page
          .locator("article")
          .filter({ hasText: "Access device" })
          .first();
        await expect(deviceCard).toBeVisible();
        await expect(
          deviceCard.getByText("Viewer: songs", { exact: true }),
        ).toBeVisible();
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await capture(page, `access-${file}-${suffix}.png`);
    }
  }

  const ownerContext = await browser.newContext();
  try {
    const login = await ownerContext.request.post(
      `${server.localUrl}/api/auth/login`,
      {
        data: {
          username: "access-owner",
          password: "access-owner-password",
        },
      },
    );
    expect(login.status()).toBe(200);
    const ownerPage = await ownerContext.newPage();
    await ownerPage.setViewportSize({ width: 1280, height: 800 });
    await gotoApp(ownerPage, server.localUrl);
    const directory = (await (
      await ownerPage.request.get(
        `${server.localUrl}/api/auth/directory?kind=user&q=Access%20Page%20User%2058`,
      )
    ).json()) as {
      items: Array<{ name: string; details?: unknown }>;
    };
    expect(directory.items).toContainEqual({
      name: "Access Page User 58",
      kind: "user",
      subject: expect.any(String),
    });
    expect(directory.items[0]).not.toHaveProperty("details");
    const librariesButton = ownerPage.getByRole("button", {
      name: "Libraries",
      exact: true,
    });
    if ((await librariesButton.getAttribute("aria-expanded")) !== "true")
      await librariesButton.click();
    await ownerPage.getByRole("button", { name: "Actions for e2e" }).click();
    await ownerPage
      .getByRole("menuitem", { name: "Access", exact: true })
      .click();
    await expect(ownerPage).toHaveURL(/\/lib\/e2e\/access/u);
    const libraryDrawer = ownerPage.getByRole("main");
    const ownerPicker = libraryDrawer.getByPlaceholder(
      "Find a person, group, or device",
      { exact: true },
    );
    await ownerPicker.fill("Access Page User 58");
    await expect(
      libraryDrawer
        .getByRole("option")
        .filter({ hasText: "Access Page User 58" }),
    ).toBeVisible();
    await libraryDrawer
      .getByRole("option")
      .filter({ hasText: "Access Page User 58" })
      .click();
    const grantResponse = ownerPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/grants" &&
        response.request().method() === "PUT",
    );
    await libraryDrawer.getByRole("button", { name: "Grant access" }).click();
    expect((await grantResponse).status()).toBe(200);
    await expect(
      libraryDrawer.getByText("Access Page User 58", { exact: true }),
    ).toBeVisible();
    await ownerPage.evaluate(() => window.scrollTo(0, 0));
    await capture(ownerPage, "library-access-owner-1280x800.png");
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await capture(ownerPage, "library-access-owner-390x844.png");
  } finally {
    await ownerContext.close();
  }
});

test("explains device-incompatible group membership and rights", async ({
  browser,
  page,
  server,
}) => {
  await openAccessPage(page, server);
  const pairingResponse = await page.request.post(
    `${server.localUrl}/api/auth/clients/pair`,
    { data: { label: "Restriction device" } },
  );
  expect(pairingResponse.status()).toBe(201);
  const { pairing } = (await pairingResponse.json()) as {
    pairing: { secret: string };
  };
  const deviceContext = await browser.newContext({ serviceWorkers: "allow" });
  let deviceId = "";
  try {
    const devicePage = await deviceContext.newPage();
    const redeemedResponse = devicePage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/clients/pair/redeem",
    );
    await gotoApp(
      devicePage,
      appUrl(server.localUrl, "/join", { c: pairing.secret }),
    );
    await devicePage
      .getByRole("link", { name: "Continue", exact: true })
      .click();
    const redeemed = await redeemedResponse;
    expect(redeemed.status()).toBe(200);
    deviceId = ((await redeemed.json()) as { client: { id: string } }).client
      .id;

    const createGroup = async (name: string) => {
      const response = await page.request.post(
        `${server.localUrl}/api/auth/groups`,
        { data: { name } },
      );
      expect(response.status()).toBe(201);
      return ((await response.json()) as { group: { id: string } }).group.id;
    };
    const adminGroupId = await createGroup("Admin-only group");
    const deviceGroupId = await createGroup("Device group");
    const grant = async (subject: string, roles: string[]) =>
      page.request.put(`${server.localUrl}/api/auth/grants`, {
        data: { subject, scope: "server", roles },
      });
    expect((await grant(`group:${adminGroupId}`, ["admin"])).status()).toBe(
      200,
    );
    const addDevice = await page.request.patch(
      `${server.localUrl}/api/auth/groups/${encodeURIComponent(deviceGroupId)}`,
      { data: { addMembers: [`client:${deviceId}`] } },
    );
    expect(addDevice.status()).toBe(200);
    expect(
      (await grant(`group:${deviceGroupId}`, ["createSessions"])).status(),
    ).toBe(200);

    await openAccessPage(page, server);
    await page.getByRole("button", { name: "Groups", exact: true }).click();
    const adminGroup = page
      .locator("article")
      .filter({ hasText: "Admin-only group" });
    await adminGroup.getByRole("button", { name: "Members" }).click();
    await expect(adminGroup).toContainText("Devices cannot join this group");
    const memberPicker = adminGroup.getByRole("combobox", {
      name: "Add a person or device",
    });
    const directoryRequest = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/auth/directory" &&
        new URL(request.url()).searchParams.get("kind") === "user",
    );
    await memberPicker.fill("Restriction device");
    await directoryRequest;
    const memberOptions = adminGroup.getByRole("listbox", {
      name: "Add a person or device",
    });
    await expect(
      memberOptions
        .getByRole("option")
        .filter({ hasText: "Restriction device" }),
    ).toHaveCount(0);

    const membershipError = await page.request.patch(
      `${server.localUrl}/api/auth/groups/${encodeURIComponent(adminGroupId)}`,
      { data: { addMembers: [`client:${deviceId}`] } },
    );
    expect(membershipError.status()).toBe(400);
    expect(await membershipError.json()).toEqual({
      error: "group_not_allowed_for_client",
      blockedRoles: [{ scope: "server", role: "admin" }],
    });

    const deviceGroup = page
      .locator("article")
      .filter({ hasText: "Device group" });
    await deviceGroup.getByRole("button", { name: "Access" }).click();
    const accessEditor = deviceGroup.locator("section").last();
    await expect(
      accessEditor.getByRole("checkbox", { name: "Administer server" }),
    ).toBeDisabled();
    await expect(
      accessEditor
        .getByRole("note")
        .filter({ hasText: "Restriction device" })
        .first(),
    ).toBeVisible();

    const groupGrantError = await grant(`group:${deviceGroupId}`, ["admin"]);
    expect(groupGrantError.status()).toBe(400);
    expect(await groupGrantError.json()).toEqual({
      error: "group_has_devices",
      blockedRoles: [{ scope: "server", role: "admin" }],
      devices: [{ id: deviceId, label: "Restriction device" }],
    });
  } finally {
    await deviceContext.close();
  }
});
