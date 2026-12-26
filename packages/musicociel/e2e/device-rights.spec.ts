import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  openAccessPage,
  startSession,
} from "./helpers.js";

test("paired tablet receives scoped roles and admins manage library access", async ({
  browser,
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  const roomId = await startSession(page, server, "Paired tablet scope");
  const pairingResponse = await page.request.post(
    `${server.localUrl}/api/auth/clients/pair`,
    {
      data: {
        label: "E2E scoped tablet",
        kind: "tablet",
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
    await device.goto(
      `${server.localUrl}/join#c=${encodeURIComponent(pairing.secret)}`,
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
      .filter({ hasText: "E2E scoped tablet" });
    await deviceCard
      .getByRole("button", { name: "Roles", exact: true })
      .click();
    const scope = deviceCard.locator("select");
    await scope.selectOption("library:e2e");
    const roleCheckboxes = deviceCard.getByRole("checkbox");
    await expect(roleCheckboxes.nth(0)).toBeChecked();
    await expect(roleCheckboxes.nth(1)).not.toBeChecked();
    await roleCheckboxes.nth(1).check();
    await deviceCard
      .getByRole("button", { name: "Save roles", exact: true })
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

test("user role scope defaults to the first available scope", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  const response = await page.request.get(`${server.localUrl}/api/auth/users`);
  expect(response.status()).toBe(200);
  const payload = (await response.json()) as
    | Array<{ id: string; name: string }>
    | { users: Array<{ id: string; name: string }> };
  const users = Array.isArray(payload) ? payload : payload.users;
  const user = users[0];
  if (!user) throw new Error("Admin fixture did not create a user");

  await openAccessPage(page, server);
  const card = page
    .getByRole("listitem")
    .filter({ hasText: user.name })
    .first();
  await card.getByRole("button", { name: "Roles", exact: true }).click();
  const scope = card.locator("select");
  await expect(scope).toHaveValue("server");
});
