import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { answerConfirmDialog, openAccessPage, gotoApp } from "./helpers.js";
import { createCookieSigner } from "@musicociel/auth/server";

const screenshots = process.env.MUSICOCIEL_UI_SHOTS;

async function capture(page: Page, name: string) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name) });
}

async function removeCookieElevation(page: Page, dataDir: string, url: string) {
  const cookie = (await page.context().cookies(url)).find(
    (candidate) => candidate.name === "musicociel_session",
  );
  if (!cookie) throw new Error("Missing session cookie");
  const secret = await readFile(join(dataDir, "auth", "cookie-secret"), "utf8");
  const signer = createCookieSigner(Buffer.from(secret, "hex"));
  const encodedPayload = cookie.value.split(".")[1];
  if (!encodedPayload) throw new Error("Invalid signed session cookie");
  const payload = JSON.parse(
    Buffer.from(encodedPayload, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  delete payload.ele;
  const token = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  await page.context().clearCookies();
  await page.context().addCookies([
    {
      ...cookie,
      value: signer.sign("musicociel_session", token),
    },
  ]);
}

test("opens reauthentication and retries an access mutation after elevation", async ({
  page,
  server,
}) => {
  await openAccessPage(page, server);
  await removeCookieElevation(page, server.dataDir, server.localUrl);
  await gotoApp(page, `${server.localUrl}/auth/groups`);
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await page
    .getByPlaceholder("Group name", { exact: true })
    .fill("Elevated Team");
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Confirm your identity", exact: true }),
  ).toBeVisible();
  await capture(page, "elevation-dialog.png");
  await dialog
    .getByLabel("Password", { exact: true })
    .fill("e2e-admin-password");
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: /Elevated Team/u }),
  ).toBeVisible();
});

test("opens reauthentication in the app and retries library creation", async ({
  page,
  server,
}) => {
  await openAccessPage(page, server);
  await removeCookieElevation(page, server.dataDir, server.localUrl);
  await gotoApp(page, server.localUrl);
  await page
    .getByRole("button", { name: "Add a library", exact: true })
    .click();
  await page
    .getByLabel("Library name", { exact: true })
    .fill("elevated-library");
  await page
    .getByRole("button", { name: "Create library", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Confirm your identity",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await capture(page, "app-elevation-dialog.png");
  await dialog
    .getByLabel("Password", { exact: true })
    .fill("e2e-admin-password");
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "elevated-library", exact: true }),
  ).toBeVisible();
});

test("entity management pages, pagination, and device pairing", async ({
  browser,
  page,
  server,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openAccessPage(page, server);
  await gotoApp(page, `${server.localUrl}/auth/account`);
  await expect(page.getByLabel("Token label", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Create token", exact: true }).click();
  const tokenLabelBox = await page
    .getByLabel("Token label", { exact: true })
    .boundingBox();
  expect(tokenLabelBox?.height ?? 0).toBeLessThanOrEqual(48);
  const tokenForm = page.locator("form").filter({
    has: page.getByLabel("Token label", { exact: true }),
  });
  await capture(page, "account.png");

  await page
    .getByLabel("Token label", { exact: true })
    .fill("UI automation token");
  await tokenForm.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Token created", { exact: true })).toBeVisible();
  const createdTokenValue = await page
    .locator("input[readonly]")
    .first()
    .inputValue();
  expect(createdTokenValue.startsWith("mcpat_")).toBe(true);
  expect(createdTokenValue).toHaveLength("mcpat_".length + 64);
  await page
    .getByRole("button", { name: "Create similar", exact: true })
    .first()
    .click();
  await expect(
    page.getByText("Token permissions copied into the creation form.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Token label", { exact: true })).toHaveValue(
    "UI automation token",
  );

  await page
    .getByLabel("Token label", { exact: true })
    .fill("Scoped automation token");
  await page.getByLabel("All PAT-eligible rights", { exact: true }).uncheck();
  const permissionBoxes = page.locator("fieldset input[type='checkbox']");
  await permissionBoxes.nth(0).check();
  await tokenForm.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Token created", { exact: true })).toBeVisible();
  await permissionBoxes.nth(0).uncheck();
  await permissionBoxes.nth(1).check();
  const scopedTokenRow = page
    .locator("li")
    .filter({ hasText: "Scoped automation token" })
    .first();
  await scopedTokenRow
    .getByRole("button", { name: "Create similar", exact: true })
    .click();
  await expect(
    page.getByText("Token permissions copied into the creation form.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(permissionBoxes.nth(0)).toBeChecked();
  await expect(permissionBoxes.nth(1)).not.toBeChecked();
  await capture(page, "account-pat-permissions.png");

  await gotoApp(page, `${server.localUrl}/auth/tokens`);
  await expect(
    page.getByRole("heading", {
      name: "Personal access tokens",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("UI automation token", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Scoped automation token", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Guest", { exact: true }).first()).toBeVisible();
  await expect(
    page.getByText("All PAT-eligible rights", { exact: true }).first(),
  ).toBeVisible();
  await capture(page, "admin-tokens.png");
  await page
    .locator("li")
    .filter({ hasText: "UI automation token" })
    .first()
    .getByRole("button", { name: "Revoke", exact: true })
    .click();
  await answerConfirmDialog(page, "Revoke", "Revoke");
  await expect(page.getByText("Token revoked.", { exact: true })).toBeVisible();
  await expect(
    page.getByText("UI automation token", { exact: true }),
  ).toHaveCount(0);

  await gotoApp(page, `${server.localUrl}/auth/users`);
  await page.getByRole("button", { name: "Create user", exact: true }).click();
  const createUserForm = page.locator("form").first();
  await createUserForm
    .getByLabel("Username", { exact: true })
    .fill("access-owner");
  await createUserForm
    .getByLabel("Display name", { exact: true })
    .fill("Access Owner");
  await createUserForm
    .getByLabel("New password", { exact: true })
    .fill("access-owner-password");
  await createUserForm
    .getByLabel("Confirm password", { exact: true })
    .fill("access-owner-password");
  await createUserForm
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(page.getByRole("link", { name: /Access Owner/u })).toBeVisible();
  const ownerUsers = (await (
    await page.request.get(
      `${server.localUrl}/api/auth/users?q=Access%20Owner&limit=10`,
    )
  ).json()) as { items: Array<{ id: string; name: string }> };
  const owner = ownerUsers.items.find((user) => user.name === "Access Owner");
  expect(owner).toBeDefined();

  const ownerPasswordRight = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: `user:${owner!.id}`,
        scope: "auth",
        roles: ["localPassword"],
      },
    },
  );
  expect(ownerPasswordRight.status()).toBe(200);
  await page.getByRole("link", { name: /Access Owner/u }).click();
  await expect(page.getByText("Password set", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Password sign-in allowed", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Local password", { exact: true })).toBeVisible();
  const ownerLock = await page.request.post(
    `${server.localUrl}/api/auth/locks`,
    {
      data: {
        subject: `user:${owner!.id}`,
        scope: "auth",
        role: "localPassword",
      },
    },
  );
  expect(ownerLock.status()).toBe(201);
  const ownerLockBody = (await ownerLock.json()) as { lock: { id: string } };
  await page.reload();
  await expect(
    page.getByText("Password sign-in not allowed", { exact: true }),
  ).toBeVisible();
  const removeOwnerLock = await page.request.delete(
    `${server.localUrl}/api/auth/locks/${encodeURIComponent(ownerLockBody.lock.id)}`,
  );
  expect(removeOwnerLock.status()).toBe(204);

  await gotoApp(page, `${server.localUrl}/auth/groups`);
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await page
    .getByPlaceholder("Group name", { exact: true })
    .fill("Access Team");
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.getByRole("link", { name: /Access Team/u }).click();
  const memberPicker = page.getByRole("combobox", { name: "Add member" });
  await memberPicker.fill("Access Owner");
  await page.getByRole("option", { name: /Access Owner/u }).click();
  const addMember = page.getByRole("button", {
    name: "Add member",
    exact: true,
  });
  await expect(addMember).toBeEnabled();
  await addMember.click();
  await expect(page.getByText("Access Owner", { exact: true })).toBeVisible();

  const grantOwner = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: `user:${owner!.id}`,
        scope: "library:e2e",
        roles: ["owner"],
      },
    },
  );
  expect(grantOwner.status()).toBe(200);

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

  await gotoApp(page, `${server.localUrl}/auth/users`);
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
    page.getByText("Access Page User 38", { exact: true }),
  ).toHaveCount(0);

  const noPasswordResponse = await page.request.post(
    `${server.localUrl}/api/auth/users`,
    {
      data: { username: "no-password-user", name: "No Password User" },
    },
  );
  expect(noPasswordResponse.status()).toBe(201);
  const noPasswordUser = (await noPasswordResponse.json()) as { id: string };
  await gotoApp(
    page,
    `${server.localUrl}/auth/users/${encodeURIComponent(noPasswordUser.id)}`,
  );
  await expect(
    page.getByText("No password set", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Password sign-in allowed", { exact: true }),
  ).toBeVisible();
  const noPasswordLock = await page.request.post(
    `${server.localUrl}/api/auth/locks`,
    {
      data: {
        subject: `user:${noPasswordUser.id}`,
        scope: "auth",
        role: "localPassword",
      },
    },
  );
  expect(noPasswordLock.status()).toBe(201);
  await page.reload();
  await expect(
    page.getByText("No password set", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Password sign-in not allowed", { exact: true }),
  ).toBeVisible();

  for (const [width, height, suffix] of [
    [1280, 800, "1280x800"],
    [390, 844, "390x844"],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const [path, file] of [
      ["/auth/users", "users"],
      ["/auth/tokens", "tokens"],
      ["/auth/groups", "groups"],
      ["/auth/invites", "invites"],
      ["/auth/devices", "devices"],
    ] as const) {
      await gotoApp(page, `${server.localUrl}${path}`);
      await expect(page.locator(".animate-pulse")).toHaveCount(0);
      await capture(page, `access-${file}-${suffix}.png`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  await gotoApp(page, `${server.localUrl}/auth/invites`);
  await page
    .getByRole("button", { name: "Create invite", exact: true })
    .click();
  await page
    .getByLabel("Invite label", { exact: true })
    .fill("Access UI invite");
  await expect(
    page.getByRole("button", { name: "30 days", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "No expiration", exact: true }),
  ).toHaveCount(0);
  await capture(page, "invite-create-compact.png");
  await page
    .getByRole("button", { name: "More expiration options", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "30 days", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "No expiration", exact: true }),
  ).toBeVisible();
  const maximumUses = page.getByLabel("Maximum uses", { exact: true });
  await expect(maximumUses).toBeEnabled();
  await page.getByLabel("Unlimited", { exact: true }).check();
  await expect(maximumUses).toBeDisabled();
  await page.getByLabel("Unlimited", { exact: true }).uncheck();
  await expect(maximumUses).toBeEnabled();
  await capture(page, "invite-create.png");
  await page
    .getByPlaceholder("Search groups", { exact: true })
    .fill("Access Team");
  await page.getByRole("checkbox", { name: /Access Team/u }).check();
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.waitForURL(/\/auth\/invites\/[^/]+/u);
  await expect(page.locator("input[readonly]").first()).toBeVisible();
  await expect(page.getByText("0 uses of 1", { exact: true })).toBeVisible();

  await gotoApp(page, `${server.localUrl}/auth/devices`);
  await page
    .getByRole("button", { name: "Create device", exact: true })
    .click();
  await page.getByLabel("Device label", { exact: true }).fill("Access device");
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.waitForURL(/\/auth\/devices\/[^/]+/u);
  await expect(page.getByText("Unpaired", { exact: true })).toBeVisible();

  const scopePicker = page
    .getByPlaceholder("Search scopes", { exact: true })
    .last();
  await scopePicker.fill("e2e");
  await page.getByRole("option", { name: /Library: e2e/u }).click();
  await page.getByRole("radio", { name: "Viewer", exact: true }).check();
  await page.getByRole("button", { name: "Save access", exact: true }).click();
  const deviceId = page.url().split("/").pop()!;
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`device:${deviceId}`)}`,
      );
      const body = (await response.json()) as {
        grants: Array<{ scope: string; roles: string[] }>;
      };
      return body.grants.some(
        (grant) =>
          grant.scope === "library:e2e" && grant.roles.includes("viewer"),
      );
    })
    .toBe(true);

  await page
    .getByRole("button", { name: "Generate pairing link", exact: true })
    .click();
  await expect(page.locator("input[readonly]").first()).toBeVisible();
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
    await devicePage
      .getByRole("link", { name: "Continue", exact: true })
      .click();
    expect((await redeemedResponse).status()).toBe(200);
    await expect(
      devicePage.getByRole("heading", { name: "e2e", exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 });
  } finally {
    await deviceContext.close();
  }
  await page.reload();
  await expect(page.getByText("Paired", { exact: true })).toBeVisible();

  await page
    .getByRole("button", { name: "Generate pairing link", exact: true })
    .click();
  const reconnectUrl = await page
    .locator("input[readonly]")
    .first()
    .inputValue();
  expect(reconnectUrl).toContain("/auth/join?c=");
  expect(reconnectUrl).not.toBe(pairingUrl);

  const pendingPairing = page
    .locator("li")
    .filter({ hasText: "Pending" })
    .filter({ hasText: "Expires" });
  await expect(pendingPairing).toBeVisible();
  await pendingPairing
    .getByRole("button", { name: "Delete pairing link", exact: true })
    .click();
  await expect(pendingPairing).toHaveCount(0);
  const reconnectSecret = new URL(reconnectUrl).searchParams.get("c");
  const deletedPreview = await page.request.post(
    `${server.localUrl}/api/auth/devices/pair/preview`,
    { data: { secret: reconnectSecret } },
  );
  expect(deletedPreview.status()).toBe(404);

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
      details: { stableId: "access-page-38" },
    });

    await ownerPage.goto(
      `${server.localUrl}/auth/access/${encodeURIComponent("library:e2e")}`,
    );
    await expect(
      ownerPage.getByRole("heading", { name: "Add access", exact: true }),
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
    await addAccessForm
      .getByRole("button", { name: "Add access", exact: true })
      .click();
    await expect(
      ownerPage.getByText("Access Page User 38", { exact: true }),
    ).toBeVisible();
    await expect(picker).toHaveValue("");
    await capture(ownerPage, "library-access-owner-1280x800.png");
  } finally {
    await ownerContext.close();
  }
});

test("scope details, autocomplete filtering, theme, and language controls", async ({
  page,
  server,
}) => {
  await openAccessPage(page, server);
  const classGrant = await page.request.put(
    `${server.localUrl}/api/auth/grants`,
    {
      data: {
        subject: "anonymous",
        scope: "library:",
        roles: ["viewer"],
      },
    },
  );
  expect(classGrant.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Access management", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /All libraries/u }),
  ).toBeVisible();
  await page.getByRole("link", { name: /Library: e2e/u }).click();
  await expect(page).toHaveURL(/\/auth\/access\/library%3Ae2e$/u);
  await expect(
    page.getByRole("heading", { name: "Add access", exact: true }),
  ).toBeVisible();
  const inheritedLink = page.getByRole("link", {
    name: /Inherited from All libraries/u,
  });
  await expect(inheritedLink).toBeVisible();
  const inheritedRow = page
    .locator("article")
    .filter({ hasText: "Inherited from All libraries" })
    .first();
  await expect(inheritedRow.getByRole("radio").first()).toBeDisabled();
  await inheritedLink.click();
  await expect(page).toHaveURL(/\/auth\/access\/library%3A$/u);
  await expect(
    page.getByRole("heading", { name: "All libraries", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Inherited from All libraries", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: /Back to list/u }).click();
  await page.getByRole("link", { name: /Library: e2e/u }).click();

  const subjectPicker = page.getByRole("combobox", {
    name: "Search users, groups or devices",
    exact: true,
  });
  await subjectPicker.click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await subjectPicker.fill("Guest");
  const guestOption = page.getByRole("option", { name: /Guest/u });
  await expect(guestOption).toBeVisible();
  await guestOption.click();
  const newAccessForm = page.locator("form").filter({ has: subjectPicker });
  const gitPush = newAccessForm.getByRole("checkbox", {
    name: "Git push",
    exact: true,
  });
  const gitPull = newAccessForm.getByRole("checkbox", {
    name: "Git pull",
    exact: true,
  });
  await gitPush.check();
  await expect(gitPush).toBeChecked();
  await expect(gitPull).toBeChecked();
  await expect(gitPull).toBeDisabled();

  await gotoApp(page, `${server.localUrl}/auth/users`);
  const userSearch = page.getByPlaceholder("Search users", { exact: true });
  await userSearch.click();
  for (const key of "GuestX") {
    await userSearch.press(key);
    await expect(userSearch).toBeFocused();
  }
  await expect(userSearch).toHaveValue("GuestX");

  const theme = page.getByLabel("Theme", { exact: true });
  await theme.selectOption("dark");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  const darkColors = await page.locator("body").evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color };
  });
  expect(darkColors).toEqual({
    background: "rgb(16, 13, 22)",
    color: "rgb(245, 241, 250)",
  });
  await theme.selectOption("light");
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/u);

  await gotoApp(page, `${server.localUrl}/auth/access`);
  await page.getByLabel("Language", { exact: true }).selectOption("fr");
  await expect(
    page.getByRole("heading", { name: "Gestion des accès", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByPlaceholder("Rechercher des ressources", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Thème", { exact: true })).toBeVisible();
  await expect(
    page.getByLabel("Thème", { exact: true }).getByRole("option", {
      name: "Système",
      exact: true,
    }),
  ).toBeAttached();
  await expect(
    page.getByLabel("Thème", { exact: true }).getByRole("option", {
      name: "Clair",
      exact: true,
    }),
  ).toBeAttached();
  await expect(
    page.getByLabel("Thème", { exact: true }).getByRole("option", {
      name: "Sombre",
      exact: true,
    }),
  ).toBeAttached();
  await expect(
    page.getByRole("link", { name: "Compte", exact: true }).first(),
  ).toBeVisible();
});

test("invite and temporary access details can be edited", async ({
  page,
  server,
}) => {
  await openAccessPage(page, server);

  const inviteResponse = await page.request.post(
    `${server.localUrl}/api/auth/invites`,
    {
      data: {
        label: "Editable invite",
        expiresInMinutes: 15,
        maxUses: 1,
        grants: [{ scope: "library:e2e", roles: ["viewer"] }],
      },
    },
  );
  expect(inviteResponse.status()).toBe(201);
  const { invite } = (await inviteResponse.json()) as {
    invite: { id: string; expires?: string };
  };
  await gotoApp(page, `${server.localUrl}/auth/invites/${invite.id}`);
  await expect(page.getByLabel("Invite label", { exact: true })).toHaveValue(
    "Editable invite",
  );
  await expect(page.locator("input[readonly]").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "15 min", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Maximum uses", { exact: true }).fill("2");
  await page.getByRole("button", { name: "48 hours", exact: true }).click();
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${server.localUrl}/api/auth/invites/${invite.id}`,
      );
      const body = (await response.json()) as {
        invite: { maxUses?: number; expires?: string };
      };
      return (
        body.invite.maxUses === 2 &&
        Date.parse(body.invite.expires ?? "") > Date.now() + 40 * 3_600_000
      );
    })
    .toBe(true);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${server.localUrl}/api/auth/invites/${invite.id}`,
      );
      return ((await response.json()) as { invite: { disabled: boolean } })
        .invite.disabled;
    })
    .toBe(true);

  const passResponse = await page.request.post(
    `${server.localUrl}/api/auth/passes`,
    {
      data: {
        label: "Editable temporary access",
        expiresInMinutes: 60,
        grants: [{ scope: "library:e2e", roles: ["viewer"] }],
      },
    },
  );
  expect(passResponse.status()).toBe(201);
  const { pass } = (await passResponse.json()) as {
    pass: { id: string; expires: string };
  };
  await gotoApp(page, `${server.localUrl}/auth/temporary-access/${pass.id}`);
  await expect(
    page.getByLabel("Temporary access label", { exact: true }),
  ).toHaveValue("Editable temporary access");
  await expect(page.locator("input[readonly]").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "1 hour", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "7 days", exact: true }).click();
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${server.localUrl}/api/auth/passes/${pass.id}`,
      );
      const body = (await response.json()) as { pass: { expires: string } };
      return Date.parse(body.pass.expires) > Date.now() + 6 * 86_400_000;
    })
    .toBe(true);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${server.localUrl}/api/auth/passes/${pass.id}`,
      );
      return ((await response.json()) as { pass: { disabled: boolean } }).pass
        .disabled;
    })
    .toBe(true);
});

test("server admins configure password length and complexity policy", async ({
  browser,
  page,
  server,
}) => {
  await openAccessPage(page, server);
  const legacy = await page.request.post(`${server.localUrl}/api/auth/users`, {
    data: {
      username: "legacy-password-user",
      name: "Legacy Password User",
      password: "legacyweak",
    },
  });
  expect(legacy.status()).toBe(201);
  await gotoApp(page, `${server.localUrl}/auth/users`);
  await page.getByText("Password policy", { exact: true }).click();
  await page.getByLabel("Minimum length", { exact: true }).fill("12");
  await page
    .getByRole("checkbox", { name: "Require a lowercase letter", exact: true })
    .check();
  await page
    .getByRole("checkbox", { name: "Require an uppercase letter", exact: true })
    .check();
  await page
    .getByRole("checkbox", { name: "Require a digit", exact: true })
    .check();
  await page
    .getByRole("checkbox", { name: "Require a symbol", exact: true })
    .check();
  await page
    .locator("form")
    .filter({ hasText: "Minimum length" })
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `${server.localUrl}/api/auth/ui/config`,
      );
      return (
        (await response.json()) as {
          passwordPolicy: {
            minLength: number;
            requireLowercase: boolean;
            requireUppercase: boolean;
            requireDigit: boolean;
            requireSymbol: boolean;
          };
        }
      ).passwordPolicy;
    })
    .toEqual({
      minLength: 12,
      requireLowercase: true,
      requireUppercase: true,
      requireDigit: true,
      requireSymbol: true,
    });

  await page.reload();
  await page.getByRole("button", { name: "Create user", exact: true }).click();
  const createUserForm = page.locator("form").filter({
    hasText: "Confirm password",
  });
  await createUserForm.getByLabel("New password", { exact: true }).fill("weak");
  await expect(
    createUserForm.getByText("Missing password requirements:", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    createUserForm.getByText("at least 12 characters", { exact: true }),
  ).toBeVisible();
  await expect(
    createUserForm.getByText("an uppercase letter", { exact: true }),
  ).toBeVisible();
  await expect(
    createUserForm.getByText("a digit", { exact: true }),
  ).toBeVisible();
  await expect(
    createUserForm.getByText("a symbol", { exact: true }),
  ).toBeVisible();
  await expect(
    createUserForm.getByText("a lowercase letter", { exact: true }),
  ).toHaveCount(0);
  await capture(page, "password-policy-feedback.png");
  await createUserForm
    .getByLabel("New password", { exact: true })
    .fill("StrongPassword1!");
  await createUserForm
    .getByLabel("Confirm password", { exact: true })
    .fill("StrongPassword1!");
  await expect(
    createUserForm.getByText("Missing password requirements:", {
      exact: true,
    }),
  ).toHaveCount(0);
  await createUserForm
    .getByRole("button", { name: "Cancel", exact: true })
    .click();

  const weak = await page.request.post(`${server.localUrl}/api/auth/users`, {
    data: {
      username: "weak-password-user",
      name: "Weak Password User",
      password: "weak",
    },
  });
  expect(weak.status()).toBe(400);
  expect(await weak.json()).toEqual({ error: "invalid_password" });
  const strong = await page.request.post(`${server.localUrl}/api/auth/users`, {
    data: {
      username: "strong-password-user",
      name: "Strong Password User",
      password: "StrongPassword1!",
    },
  });
  expect(strong.status()).toBe(201);

  const legacyContext = await browser.newContext();
  try {
    const legacyPage = await legacyContext.newPage();
    await legacyPage.goto(`${server.localUrl}/auth/login`);
    await legacyPage
      .getByLabel("Username", { exact: true })
      .fill("legacy-password-user");
    await legacyPage.getByLabel("Password", { exact: true }).fill("legacyweak");
    await legacyPage
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(
      legacyPage.getByRole("heading", {
        name: "Password change required",
        exact: true,
      }),
    ).toBeVisible();
    await legacyPage
      .getByLabel("New password", { exact: true })
      .fill("legacyweak");
    await expect(
      legacyPage.getByText("Missing password requirements:", { exact: true }),
    ).toBeVisible();
    await capture(legacyPage, "forced-password-change.png");
    await legacyPage
      .getByLabel("New password", { exact: true })
      .fill("StrongPassword1!");
    await legacyPage
      .getByLabel("Confirm password", { exact: true })
      .fill("StrongPassword1!");
    await legacyPage
      .getByRole("button", { name: "Set new password", exact: true })
      .click();
    await expect(legacyPage).toHaveURL(/\/$/u);
    const config = await legacyPage.request.get(
      `${server.localUrl}/api/auth/ui/config`,
    );
    expect(
      ((await config.json()) as { user?: { localUsername?: string } }).user
        ?.localUsername,
    ).toBe("legacy-password-user");
  } finally {
    await legacyContext.close();
  }

  const deleteTarget = await page.request.post(
    `${server.localUrl}/api/auth/users`,
    {
      data: {
        username: "delete-password-user",
        name: "Delete Password User",
        password: "StrongPassword1!",
      },
    },
  );
  expect(deleteTarget.status()).toBe(201);
  const deleteUser = (await deleteTarget.json()) as { id: string };
  await gotoApp(
    page,
    `${server.localUrl}/auth/users/${encodeURIComponent(deleteUser.id)}`,
  );
  await capture(page, "admin-delete-password.png");
  await page
    .getByRole("button", { name: "Delete password", exact: true })
    .click();
  await answerConfirmDialog(page, "Delete password", "Delete password");
  await expect(
    page.getByText("No password set", { exact: true }),
  ).toBeVisible();
  const deletedLogin = await page.request.post(
    `${server.localUrl}/api/auth/login`,
    {
      data: {
        username: "delete-password-user",
        password: "StrongPassword1!",
      },
    },
  );
  expect(deletedLogin.status()).toBe(401);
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
      .getByRole("link", { name: "Continue", exact: true })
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
  await gotoApp(page, `${server.localUrl}/auth/access-locks`);
  await expect(
    page.getByRole("heading", { name: "Access locks", exact: true }),
  ).toBeVisible();
  const lockScopePicker = page.getByRole("combobox", {
    name: "Any scope",
    exact: true,
  });
  await lockScopePicker.fill("e2e");
  await page.getByRole("option", { name: /Library: e2e/u }).click();
  const lockRolePicker = page.getByRole("combobox", {
    name: "Any permission",
    exact: true,
  });
  await lockRolePicker.fill("Viewer");
  await page.getByRole("option", { name: /^Viewer$/u }).click();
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

  await lockScopePicker.fill("Server");
  await page.getByRole("option", { name: /^Server$/u }).click();
  await lockRolePicker.fill("Create sessions");
  await page.getByRole("option", { name: /^Create sessions$/u }).click();
  await subject.fill("temporary");
  await page.getByRole("option", { name: /Any temporary access/u }).click();
  await page.getByRole("button", { name: "Add lock", exact: true }).click();
  const passLockRow = page
    .locator("li")
    .filter({ hasText: "Server" })
    .filter({ hasText: "Create sessions" })
    .filter({ hasText: "Any temporary access" });
  await expect(passLockRow).toBeVisible();
  const locksWithPass = (await (
    await page.request.get(`${server.localUrl}/api/auth/locks`)
  ).json()) as {
    locks: Array<{ scope?: string; role?: string; subject?: string }>;
  };
  expect(locksWithPass.locks).toContainEqual(
    expect.objectContaining({
      scope: "server",
      role: "createSessions",
      subject: "pass",
    }),
  );
  await passLockRow
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(passLockRow).toHaveCount(0);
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
      .getByRole("link", { name: "Continue", exact: true })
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
      .getByRole("link", { name: "Continue", exact: true })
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

  await gotoApp(page, `${server.localUrl}/auth/access`);
  await page
    .getByPlaceholder("Search scopes", { exact: true })
    .fill("Display group device");
  await expect(
    page.getByText("No manageable scope found.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/^Display:/u)).toHaveCount(0);

  await gotoApp(page, `${server.localUrl}/#/display-groups`);
  await page
    .getByLabel("Display Group name", { exact: true })
    .fill("Front displays");
  await page
    .getByRole("button", { name: "Create Display Group", exact: true })
    .click();
  const groupRow = page.locator("li").filter({ hasText: "Front displays" });
  await expect(groupRow).toBeVisible();
  await expect(groupRow.locator("select")).toHaveCount(0);
  const displaySearch = groupRow.getByRole("combobox", {
    name: "Add display",
    exact: true,
  });
  await displaySearch.click();
  await expect(groupRow.getByRole("option")).toHaveCount(0);
  await displaySearch.fill("Display group");
  await groupRow.getByRole("option", { name: /Display group device/u }).click();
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
test("effective public local-password signup is exposed on the login page", async ({
  browser,
  page,
  server,
}) => {
  await openAccessPage(page, server);
  const grant = await page.request.put(`${server.localUrl}/api/auth/grants`, {
    data: {
      subject: "anonymous",
      scope: "auth",
      roles: ["localPassword"],
      level: "admin",
    },
  });
  expect(grant.status()).toBe(200);

  const context = await browser.newContext();
  try {
    const signupPage = await context.newPage();
    await signupPage.goto(`${server.localUrl}/auth/login`);
    await signupPage
      .getByRole("button", { name: "Create an account", exact: true })
      .click();
    await signupPage
      .getByLabel("Username", { exact: true })
      .fill("public-signup-user");
    await signupPage
      .getByLabel("Display name", { exact: true })
      .fill("Public Signup User");
    await signupPage
      .getByLabel("New password", { exact: true })
      .fill("public-signup-password");
    await signupPage
      .getByLabel("Confirm password", { exact: true })
      .fill("public-signup-password");
    await signupPage
      .getByRole("button", { name: "Create an account", exact: true })
      .click();
    await signupPage.waitForURL(
      (url) => !url.pathname.startsWith("/auth/login"),
    );
  } finally {
    await context.close();
  }
});
