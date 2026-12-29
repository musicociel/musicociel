import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  openAuthAccessPage,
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
    `${server.localUrl}/api/auth/devices/pair`,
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
        new URL(response.url()).pathname === "/api/auth/devices/pair/redeem" &&
        response.request().method() === "POST",
    );
    await gotoApp(
      device,
      `${server.localUrl}/auth/join?c=${encodeURIComponent(pairing.secret)}`,
    );
    const continueLink = device.getByRole("button", {
      name: "Continue",
      exact: true,
    });
    await expect(continueLink).toBeVisible();
    await continueLink.click();
    const redeemed = await redeemedResponse;
    expect(redeemed.status()).toBe(200);
    const devicesResponse = await page.request.get(
      `${server.localUrl}/api/auth/devices`,
    );
    const devicesPayload = (await devicesResponse.json()) as {
      items: Array<{ device: { id: string; label: string } }>;
    };
    const pairedDevice = devicesPayload.items.find(
      (row) => row.device.label === "E2E scoped device",
    )?.device;
    if (!pairedDevice) throw new Error("Paired device not found");

    const grantsResponse = await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`device:${pairedDevice.id}`)}`,
    );
    expect(grantsResponse.status()).toBe(200);
    const { grants } = (await grantsResponse.json()) as {
      grants: Array<{ scope: string; roles: string[] }>;
    };
    expect(grants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: "library:e2e", roles: ["viewer"] }),
        expect.objectContaining({
          scope: `session:${roomId}`,
          roles: ["follower"],
        }),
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

    await openAuthAccessPage(page, "library:e2e");
    const deviceCard = page
      .locator("article")
      .filter({ hasText: "E2E scoped device" });
    const viewer = deviceCard.getByRole("radio", { name: "Viewer" });
    const editor = deviceCard.getByRole("radio", { name: "Editor" });
    await expect(viewer).toBeChecked();
    await expect(editor).not.toBeChecked();
    await deviceCard.getByText("Editor", { exact: true }).click();
    await deviceCard.getByRole("button", { name: "Save", exact: true }).click();
    const updatedGrants = await page.request.get(
      `${server.localUrl}/api/auth/grants?subject=${encodeURIComponent(`device:${pairedDevice.id}`)}`,
    );
    const updated = (await updatedGrants.json()) as {
      grants: Array<{ scope: string; roles: string[] }>;
    };
    expect(updated.grants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: "library:e2e",
          roles: ["editor"],
        }),
        expect.objectContaining({
          scope: `session:${roomId}`,
          roles: ["follower"],
        }),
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

  await openAuthAccessPage(page, "server");
  const userPage = page.getByRole("main");
  await expect(
    userPage.getByRole("heading", { name: "Server", exact: true }),
  ).toBeVisible();
  const firstGrant = userPage.locator("article").first();
  await firstGrant
    .getByText("Show advanced permissions", { exact: true })
    .click();
  await expect(
    firstGrant.getByText("Administer server", { exact: true }),
  ).toBeVisible();
  await expect(
    userPage.getByText(user.name, { exact: true }).first(),
  ).toBeVisible();
});
