import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  appUrl,
  authenticateAsAdmin,
  openAccessPage,
  startSession,
  gotoApp,
} from "./helpers.js";

test("paired device receives scoped roles and admins manage library access", async ({
  browser,
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  const roomId = await startSession(page, server, "Paired device scope");
  const pairingResponse = await page.request.post(
    `${server.localUrl}/api/auth/clients/pair`,
    {
      data: {
        label: "E2E scoped device",
        grants: [
          { scope: "library:e2e", roles: ["viewer"] },
          { scope: `session:${roomId}`, roles: ["follower"] },
        ],
      },
    },
  );
  expect(pairingResponse.status()).toBe(201);
  const { pairing } = (await pairingResponse.json()) as {
    pairing: { secret: string };
  };

  let deviceContext: BrowserContext | undefined;
  try {
    deviceContext = await browser.newContext({ serviceWorkers: "allow" });
    const device = await deviceContext.newPage();
    const redeemedResponse = device.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/clients/pair/redeem" &&
        response.request().method() === "POST",
    );
    await gotoApp(
      device,
      appUrl(server.localUrl, "/join", { c: pairing.secret }),
    );
    const continueLink = device.getByRole("link", {
      name: "Continue",
      exact: true,
    });
    await expect(continueLink).toBeVisible();
    await continueLink.click();
    const redeemed = await redeemedResponse;
    expect(redeemed.status()).toBe(200);
    const { client } = (await redeemed.json()) as {
      client: { id: string };
    };

    const grantsResponse = await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`client:${client.id}`)}`,
    );
    expect(grantsResponse.status()).toBe(200);
    const { grants } = (await grantsResponse.json()) as {
      grants: Array<{ scope: string; roles: string[] }>;
    };
    expect(grants).toEqual(
      expect.arrayContaining([
        { scope: "library:e2e", roles: ["viewer"] },
        { scope: `session:${roomId}`, roles: ["follower"] },
      ]),
    );

    const sessionRolesFor = async () =>
      device.evaluate(async (room) => {
        const response = await fetch("/api/sessions", { cache: "no-store" });
        const sessions = (await response.json()) as Array<{
          id: string;
          roles?: string[];
        }>;
        const session = sessions.find(({ id }) => id === room);
        return session?.roles ?? [];
      }, roomId);
    await expect.poll(sessionRolesFor).toContain("follower");
    const sessionRoles = await sessionRolesFor();
    expect(sessionRoles).toContain("follower");
    expect(sessionRoles).not.toContain("host");

    await openAccessPage(page, server);
    const devicesButton = page.getByRole("button", {
      name: "Devices",
      exact: true,
    });
    await devicesButton.click();
    const deviceCard = page
      .getByRole("listitem")
      .filter({ hasText: "E2E scoped device" });
    await deviceCard
      .getByRole("button", { name: "Access", exact: true })
      .click();
    const viewer = deviceCard.getByRole("checkbox", { name: "Viewer" });
    const editor = deviceCard.getByRole("checkbox", { name: "Editor" });
    await expect(viewer).toBeChecked();
    await expect(editor).not.toBeChecked();
    await editor.check();
    await editor
      .locator("xpath=ancestor::li[1]")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    const updatedGrants = await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`client:${client.id}`)}`,
    );
    const updated = (await updatedGrants.json()) as {
      grants: Array<{ scope: string; roles: string[] }>;
    };
    expect(updated.grants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: "library:e2e",
          roles: expect.arrayContaining(["viewer", "editor"]),
        }),
        { scope: `session:${roomId}`, roles: ["follower"] },
      ]),
    );
  } finally {
    await Promise.all(
      deviceContext?.pages().map((devicePage) => devicePage.close()) ?? [],
    );
    await deviceContext?.close();
  }
});

test("user access management shows named scope and role labels", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  const response = await page.request.get(`${server.localUrl}/api/auth/users`);
  expect(response.status()).toBe(200);
  const payload = (await response.json()) as {
    items: Array<{ id: string; name: string }>;
  };
  const user = payload.items[0];
  if (!user) throw new Error("Admin fixture did not create a user");

  await openAccessPage(page, server);
  const card = page
    .getByRole("listitem")
    .filter({ hasText: user.name })
    .first();
  await card.getByRole("button", { name: "Access", exact: true }).click();
  await expect(page).toHaveURL(/\/devices\/users\/[^/]+/u);
  const userPage = page.getByRole("main");
  await expect(userPage.getByText("Server", { exact: true })).toBeVisible();
  await expect(
    userPage.getByText("Administer server", { exact: true }),
  ).toBeVisible();
});
