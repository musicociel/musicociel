import { appUrl, gotoApp, expectAppUrl } from "./helpers.js";
import { expect, test } from "./fixtures.js";

test("normal server startup does not print a device pairing link", async ({
  server,
}) => {
  expect(/pair a device|#\/join#c=|qr code/iu.test(server.output())).toBe(
    false,
  );
});

test("a fresh server without libraries shows the empty admin state", async ({
  emptyServer,
  page,
}) => {
  await gotoApp(page, emptyServer.localUrl);
  await expect(
    page.getByText("No libraries yet.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Libraries", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add a library", exact: true }),
  ).toBeVisible();
  const response = await page.request.get(
    `${emptyServer.localUrl}/api/libraries`,
  );
  expect(response.status()).toBe(200);
  await expect(response.json()).resolves.toEqual([]);
});

test("sessions disabled by ui.yml are hidden and not fetched", async ({
  sessionsDisabledServer,
  page,
}) => {
  const sessionRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/sessions")) {
      sessionRequests.push(request.url());
    }
  });
  await gotoApp(page, sessionsDisabledServer.localUrl);
  await expect(
    page.getByText("No libraries yet.", { exact: true }),
  ).toBeVisible();
  expect(await page.locator('a[href*="#/session"]').count()).toBe(0);
  expect(sessionRequests).toEqual([]);
});

test("first-admin signup updates the persistent menu after Continue", async ({
  anonymousServer,
  page,
}) => {
  const bootstrapUrl = anonymousServer.bootstrapUrl();
  expect(bootstrapUrl).toBeTruthy();
  const appOrigin = new URL(bootstrapUrl!).origin;
  let documentLoads = 0;
  page.on("load", () => {
    documentLoads += 1;
  });

  await gotoApp(page, bootstrapUrl!);
  await page.getByLabel("Username").fill("bootstrap-admin");
  await page.getByLabel("Display name").fill("Bootstrap Admin");
  await page.getByLabel("Password").fill("bootstrap-password-123");
  await page
    .getByRole("button", { name: "Create admin account", exact: true })
    .click();
  await expect(
    page.getByText("Account created and access granted.", { exact: true }),
  ).toBeVisible();

  const loadsBeforeContinue = documentLoads;
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  await expectAppUrl(page, appUrl(appOrigin, "/"));
  const moreButton = page.getByRole("button", { name: "More", exact: true });
  await moreButton.click();
  const menu = page.locator("#header-more-menu");
  await expect(menu).toContainText("Bootstrap Admin");
  await expect(
    menu.getByRole("button", { name: "Sign out", exact: true }),
  ).toBeVisible();
  expect(documentLoads).toBe(loadsBeforeContinue);
});

test("local sign-in without returnTo updates the menu without a reload", async ({
  anonymousServer,
  page,
}) => {
  const bootstrapUrl = anonymousServer.bootstrapUrl();
  expect(bootstrapUrl).toBeTruthy();
  const secret = new URL(bootstrapUrl!).hash.split("#i=")[1];
  const signup = await fetch(`${anonymousServer.localUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "login-user",
      name: "Login User",
      password: "login-user-password-123",
      inviteSecret: secret,
    }),
  });
  expect(signup.status).toBe(201);

  let documentLoads = 0;
  page.on("load", () => {
    documentLoads += 1;
  });
  await gotoApp(page, appUrl(anonymousServer.localUrl, "/login"));
  const loadsAfterInitialNavigation = documentLoads;
  await page.getByLabel("Username").fill("login-user");
  await page.getByLabel("Password").fill("login-user-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Login User", exact: true }),
  ).toBeVisible();
  await expectAppUrl(page, appUrl(anonymousServer.localUrl, "/login"));
  await page.getByRole("button", { name: "More", exact: true }).click();
  const menu = page.locator("#header-more-menu");
  await expect(menu).toContainText("Login User");
  await expect(
    menu.getByRole("button", { name: "Sign out", exact: true }),
  ).toBeVisible();
  expect(documentLoads).toBe(loadsAfterInitialNavigation);
});
