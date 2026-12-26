import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.js";
import { openAccessPage, selectSubjectByName } from "./helpers.js";

const screenshots = process.env.CI
  ? join(process.cwd(), "test-results", "ui-shots")
  : join(process.env.HOME ?? process.cwd(), "ui-shots");

async function capture(page: import("@playwright/test").Page, name: string) {
  await page.screenshot({ path: join(screenshots, name) });
}

test("named access management, pagination, and Band Tablet pairing", async ({
  browser,
  page,
  server,
}) => {
  await mkdir(screenshots, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await openAccessPage(page, server);

  await page.getByRole("button", { name: "Add user", exact: true }).click();
  const userDrawer = page.getByRole("dialog", { name: "Add a user" });
  await userDrawer.getByLabel("Username").fill("access-owner");
  await userDrawer.getByLabel("Display name").fill("Access Owner");
  await userDrawer
    .getByLabel("Password (at least 8 characters)")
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
  const editorScope = editorUserRow.locator("select");
  await expect(editorScope).toHaveValue("server");
  await editorScope.selectOption("library:e2e");
  await editorUserRow.getByRole("checkbox", { name: "Editor" }).check();
  const editorGrantResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/grants" &&
      response.request().method() === "PUT",
  );
  await editorUserRow
    .getByRole("button", { name: "Save", exact: true })
    .click();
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
  await pairingDrawer.getByRole("button", { name: "Band Tablet" }).click();
  await pairingDrawer
    .getByRole("combobox", { name: "e2e", exact: true })
    .selectOption("viewer");
  await page.setViewportSize({ width: 1280, height: 800 });
  await capture(page, "band-tablet-pairing-1280x800.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "band-tablet-pairing-390x844.png");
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
    await devicePage.goto(pairingUrl!.trim());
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
  const tablet = clientPage.items.find(
    (item) => item.client.label === "Band Tablet",
  );
  expect(tablet).toBeDefined();
  const tabletGrants = (await (
    await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`client:${tablet!.client.id}`)}`,
    )
  ).json()) as { grants: Array<{ scope: string; roles: string[] }> };
  expect(tabletGrants.grants).toContainEqual({
    scope: "library:e2e",
    roles: ["viewer"],
  });
  await pairingDrawer.getByRole("button", { name: "Close" }).first().click();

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
        const tabletCard = page
          .locator("article")
          .filter({ hasText: "Band Tablet" })
          .first();
        await expect(tabletCard).toBeVisible();
        await expect(
          tabletCard.getByText("Viewer: songs", { exact: true }),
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
    await ownerPage.goto(server.localUrl);
    const directory = (await (
      await ownerPage.request.get(
        `${server.localUrl}/api/auth/directory?kind=user&q=Access%20Page%20User%2058`,
      )
    ).json()) as {
      items: Array<{ name: string; detail?: string }>;
    };
    expect(directory.items).toContainEqual({
      name: "Access Page User 58",
      kind: "user",
      subject: expect.any(String),
    });
    expect(directory.items[0]).not.toHaveProperty("detail");
    const librariesButton = ownerPage.getByRole("button", {
      name: "Libraries",
      exact: true,
    });
    if ((await librariesButton.getAttribute("aria-expanded")) !== "true")
      await librariesButton.click();
    await ownerPage
      .locator("summary")
      .filter({ hasText: "Actions for e2e" })
      .click();
    await ownerPage
      .getByRole("menuitem", { name: "Access", exact: true })
      .click();
    const libraryDrawer = ownerPage.getByRole("dialog", {
      name: "Access: e2e",
    });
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
    await ownerPage.screenshot({
      path: join(screenshots, "library-access-owner-1280x800.png"),
    });
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await ownerPage.screenshot({
      path: join(screenshots, "library-access-owner-390x844.png"),
    });
  } finally {
    await ownerContext.close();
  }
});
