import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { answerConfirmDialog, openAccessPage, gotoApp } from "./helpers.js";

const screenshots = process.env.MUSICOCIEL_UI_SHOTS;

async function capture(page: Page, name: string) {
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

  const createUserForm = page.locator("form").first();
  await createUserForm
    .getByLabel("Username", { exact: true })
    .fill("access-owner");
  await createUserForm
    .getByLabel("Display name", { exact: true })
    .fill("Access Owner");
  await createUserForm
    .getByLabel("Password", { exact: true })
    .fill("access-owner-password");
  await createUserForm
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Access Owner" }),
  ).toBeVisible();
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
  await page.getByRole("button", { name: "New group", exact: true }).click();
  const groupRow = page.locator("article").filter({ hasText: "Access Team" });
  await expect(groupRow).toBeVisible();
  const memberPicker = groupRow.getByRole("combobox", { name: "Add member" });
  await memberPicker.fill("Access Owner");
  await expect(
    groupRow.getByRole("option").filter({ hasText: "Access Owner" }),
  ).toBeVisible();
  await capture(page, "subject-picker-open-1280x800.png");
  await groupRow
    .getByRole("option")
    .filter({ hasText: "Access Owner" })
    .click();
  await groupRow
    .getByRole("button", { name: "Add member", exact: true })
    .click();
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

  for (let index = 0; index < 40; index += 1) {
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
    page.getByText("Showing 20 of 42", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(
    page.getByText("Showing 40 of 42", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(
    page.getByText("Showing 42 of 42", { exact: true }),
  ).toBeVisible();

  const userSearch = page.getByPlaceholder("Search users", { exact: true });
  expect((await userSearch.boundingBox())?.width ?? 0).toBeGreaterThan(100);
  await userSearch.fill("Access Page User 39");
  await expect(
    page.getByText("Access Page User 39", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Access Page User 38" }),
  ).toHaveCount(0);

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
      await capture(page, `access-${file}-${suffix}.png`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole("button", { name: "Invites", exact: true }).click();
  await page
    .getByLabel("Invite label", { exact: true })
    .fill("Access UI invite");
  await page
    .getByRole("checkbox", { name: "Access Team", exact: true })
    .check();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator('img[alt="QR code"]')).toBeVisible();
  await expect(page.locator("input[readonly]").first()).toBeVisible();

  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await page.getByLabel("Device label", { exact: true }).fill("Access device");
  await page.getByText("Advanced permissions", { exact: true }).click();
  await page
    .locator("fieldset")
    .filter({ hasText: "Library: e2e" })
    .getByRole("checkbox", { name: "Viewer", exact: true })
    .check();
  await capture(page, "device-pairing-1280x800.png");
  await page.getByRole("button", { name: "Pair device", exact: true }).click();
  await expect(page.locator('img[alt="QR code"]')).toBeVisible();
  const pairingUrl = await page.locator("input[readonly]").first().inputValue();
  expect(pairingUrl).toContain("/auth/join?c=");

  const deviceContext = await browser.newContext({ serviceWorkers: "allow" });
  try {
    const devicePage = await deviceContext.newPage();
    const redeemedResponse = devicePage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/devices/pair/redeem" &&
        response.request().method() === "POST",
    );
    await devicePage.goto(pairingUrl);
    const continueButton = devicePage.getByRole("button", {
      name: "Continue",
      exact: true,
    });
    await expect(continueButton).toBeVisible();
    await continueButton.click();
    expect((await redeemedResponse).status()).toBe(200);
    await expect(
      devicePage.getByRole("heading", { name: "e2e", exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 });
  } finally {
    await deviceContext.close();
  }

  const devicesPage = (await (
    await page.request.get(`${server.localUrl}/api/auth/devices?limit=200`)
  ).json()) as {
    items: Array<{ device: { id: string; label: string } }>;
  };
  const device = devicesPage.items.find(
    (item) => item.device.label === "Access device",
  );
  expect(device).toBeDefined();
  const deviceGrants = (await (
    await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`device:${device!.device.id}`)}`,
    )
  ).json()) as { grants: Array<{ scope: string; roles: string[] }> };
  expect(deviceGrants.grants).toContainEqual(
    expect.objectContaining({
      scope: "library:e2e",
      roles: ["viewer"],
    }),
  );

  await page.getByRole("button", { name: "Devices", exact: true }).click();
  const deviceRow = page.locator("li").filter({ hasText: "Access device" });
  await expect(deviceRow).toBeVisible();
  await deviceRow
    .getByRole("button", { name: "Reconnect", exact: true })
    .click();
  await expect(page.locator('img[alt="QR code"]')).toBeVisible();
  const reconnectUrl = await page
    .locator("input[readonly]")
    .first()
    .inputValue();
  expect(reconnectUrl).toContain("/auth/join?c=");
  expect(reconnectUrl).not.toBe(pairingUrl);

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
    const directory = (await (
      await ownerPage.request.get(
        `${server.localUrl}/api/auth/directory?kind=user&q=Access%20Page%20User%2038`,
      )
    ).json()) as {
      items: Array<{ name: string; details?: unknown }>;
    };
    expect(directory.items).toContainEqual({
      name: "Access Page User 38",
      kind: "user",
      subject: expect.any(String),
    });
    expect(directory.items[0]).not.toHaveProperty("details");

    await ownerPage.goto(
      `${server.localUrl}/auth/access?scope=${encodeURIComponent("library:e2e")}`,
    );
    await expect(
      ownerPage.getByRole("heading", {
        name: "Access management",
        exact: true,
      }),
    ).toBeVisible();
    const picker = ownerPage.getByPlaceholder(
      "Search users, groups or devices",
      {
        exact: true,
      },
    );
    await picker.fill("Access Page User 38");
    await ownerPage
      .getByRole("option", { name: /Access Page User 38/u })
      .click();
    const addAccessForm = ownerPage.locator("form").first();
    await expect(
      addAccessForm.getByRole("radio", { name: "Viewer", exact: true }),
    ).toBeVisible();
    await ownerPage
      .getByRole("button", { name: "Add access", exact: true })
      .click();
    await expect(
      ownerPage.getByText("Access Page User 38", { exact: true }),
    ).toBeVisible();
    await capture(ownerPage, "library-access-owner-1280x800.png");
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
    `${server.localUrl}/api/auth/devices/pair`,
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
        new URL(response.url()).pathname === "/api/auth/devices/pair/redeem",
    );
    await gotoApp(
      devicePage,
      `${server.localUrl}/auth/join?c=${encodeURIComponent(pairing.secret)}`,
    );
    await devicePage
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    const redeemed = await redeemedResponse;
    expect(redeemed.status()).toBe(200);
    const deviceRows = (await (
      await page.request.get(`${server.localUrl}/api/auth/devices?limit=200`)
    ).json()) as {
      items: Array<{ device: { id: string; label: string } }>;
    };
    deviceId =
      deviceRows.items.find(
        (item) => item.device.label === "Restriction device",
      )?.device.id ?? "";
    expect(deviceId).toBeTruthy();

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
      { data: { addMembers: [`device:${deviceId}`] } },
    );
    expect(addDevice.status()).toBe(200);
    expect(
      (await grant(`group:${deviceGroupId}`, ["createSessions"])).status(),
    ).toBe(200);

    const membershipError = await page.request.patch(
      `${server.localUrl}/api/auth/groups/${encodeURIComponent(adminGroupId)}`,
      { data: { addMembers: [`device:${deviceId}`] } },
    );
    expect(membershipError.status()).toBe(400);
    expect(await membershipError.json()).toEqual({
      error: "group_not_allowed_for_device",
      blockedRoles: [{ scope: "server", role: "admin" }],
    });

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

test("server admins manage access locks with guided selectors", async ({
  page,
  server,
}) => {
  await openAccessPage(page, server);
  await expect(
    page.getByRole("heading", { name: "Access locks", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Scope (optional)", exact: true })
    .selectOption("library:e2e");
  await page
    .getByRole("combobox", { name: "Permission (optional)", exact: true })
    .selectOption("viewer");
  const subject = page.getByRole("combobox", {
    name: "Any subject",
    exact: true,
  });
  await subject.fill("Everyone");
  await page.getByRole("option", { name: /Everyone \(public\)/u }).click();
  await page.getByRole("button", { name: "Add lock", exact: true }).click();
  const lockRow = page
    .locator("li")
    .filter({ hasText: "Library: e2e" })
    .filter({ hasText: "Viewer" })
    .filter({ hasText: "Everyone (public)" });
  await expect(lockRow).toBeVisible();
  const locks = (await (
    await page.request.get(`${server.localUrl}/api/auth/locks`)
  ).json()) as {
    locks: Array<{ scope?: string; role?: string; subject?: string }>;
  };
  expect(locks.locks).toContainEqual(
    expect.objectContaining({
      scope: "library:e2e",
      role: "viewer",
      subject: "anonymous",
    }),
  );
  await lockRow.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(lockRow).toHaveCount(0);
});

test("a paired device can rename and forget itself", async ({
  browser,
  page,
  server,
}) => {
  await openAccessPage(page, server);
  const pairingResponse = await page.request.post(
    `${server.localUrl}/api/auth/devices/pair`,
    { data: { label: "Self service device" } },
  );
  expect(pairingResponse.status()).toBe(201);
  const { pairing } = (await pairingResponse.json()) as {
    pairing: { secret: string };
  };

  const deviceContext = await browser.newContext({ serviceWorkers: "allow" });
  try {
    const devicePage = await deviceContext.newPage();
    await devicePage.goto(
      `${server.localUrl}/auth/join?c=${encodeURIComponent(pairing.secret)}`,
    );
    await devicePage
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    await devicePage.goto(`${server.localUrl}/auth/account`);
    const deviceCard = devicePage
      .locator("section")
      .filter({ hasText: "This device" })
      .first();
    await expect(deviceCard).toBeVisible();
    await deviceCard
      .getByLabel("Device label", { exact: true })
      .fill("Renamed device");
    await deviceCard.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(async () => {
        const response = await page.request.get(
          `${server.localUrl}/api/auth/devices?limit=200`,
        );
        const body = (await response.json()) as {
          items: Array<{ device: { label: string } }>;
        };
        return body.items.some(
          (item) => item.device.label === "Renamed device",
        );
      })
      .toBe(true);

    await deviceCard
      .getByRole("button", { name: "Forget this device", exact: true })
      .click();
    await deviceCard
      .getByRole("button", { name: "Forget this device", exact: true })
      .click();
    await expect(deviceCard).toHaveCount(0);
    const devices = (await (
      await page.request.get(`${server.localUrl}/api/auth/devices?limit=200`)
    ).json()) as { items: unknown[] };
    expect(devices.items).toHaveLength(0);
  } finally {
    await deviceContext.close();
  }
});

test("server admins manage display groups from the app", async ({
  browser,
  page,
  server,
}) => {
  await openAccessPage(page, server);
  const pairingResponse = await page.request.post(
    `${server.localUrl}/api/auth/devices/pair`,
    { data: { label: "Display group device" } },
  );
  expect(pairingResponse.status()).toBe(201);
  const { pairing } = (await pairingResponse.json()) as {
    pairing: { secret: string };
  };
  const deviceContext = await browser.newContext({ serviceWorkers: "allow" });
  try {
    const devicePage = await deviceContext.newPage();
    await devicePage.goto(
      `${server.localUrl}/auth/join?c=${encodeURIComponent(pairing.secret)}`,
    );
    await devicePage
      .getByRole("button", { name: "Continue", exact: true })
      .click();
  } finally {
    await deviceContext.close();
  }
  const devices = (await (
    await page.request.get(`${server.localUrl}/api/auth/devices?limit=200`)
  ).json()) as {
    items: Array<{ device: { id: string; label: string } }>;
  };
  const device = devices.items.find(
    (item) => item.device.label === "Display group device",
  )?.device;
  expect(device).toBeDefined();

  await gotoApp(page, `${server.localUrl}/#/display-groups`);
  await page
    .getByLabel("Display Group name", { exact: true })
    .fill("Front displays");
  await page
    .getByRole("button", { name: "Create Display Group", exact: true })
    .click();
  const groupRow = page.locator("li").filter({ hasText: "Front displays" });
  await expect(groupRow).toBeVisible();
  await groupRow.locator("select").selectOption(device!.id);
  await groupRow
    .getByRole("button", { name: "Add display", exact: true })
    .click();
  await expect(
    groupRow.getByText("Display group device", { exact: true }),
  ).toBeVisible();

  await groupRow.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(
    groupRow.getByText("No displays are assigned to this group.", {
      exact: true,
    }),
  ).toBeVisible();
  await groupRow.getByRole("button", { name: "Delete", exact: true }).click();
  await answerConfirmDialog(page, "Front displays", "Delete");
  await expect(groupRow).toHaveCount(0);
});
