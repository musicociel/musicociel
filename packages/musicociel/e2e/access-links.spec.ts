import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  joinSession,
  openSessionPanel,
  startSession,
} from "./helpers.js";

test("session Guest QR passes can be paused and deleted to revoke access", async ({
  browser,
  page,
  server,
}) => {
  let guestContext: BrowserContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    await startSession(page, server, "Guest Pass lifecycle");
    const roomId = new URL(page.url()).pathname.split("/").at(-1);
    if (!roomId) throw new Error("Session did not receive a room id");

    await openSessionPanel(page);
    await page.getByRole("tab", { name: "Share", exact: true }).click();
    const share = page.getByRole("dialog", { name: "Session", exact: true });
    const label = "E2E guest pass lifecycle";
    await share.getByPlaceholder("Label (optional)").fill(label);
    await share.getByLabel("Guest role").selectOption("operator");
    const createButton = share.getByRole("button", {
      name: "Create Guest QR",
      exact: true,
    });
    const [createdResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/auth/passes" &&
          response.request().method() === "POST",
      ),
      createButton.click(),
    ]);
    expect(createdResponse.status()).toBe(201);
    const { pass } = (await createdResponse.json()) as {
      pass: {
        id: string;
        secret: string;
        grants: Array<{ scope: string; roles: string[] }>;
      };
    };
    expect(pass.grants).toEqual([
      { scope: `session:${roomId}`, roles: ["operator"] },
    ]);
    await expect(
      share.getByRole("img", { name: "Guest pass QR code" }),
    ).toBeVisible();

    guestContext = await browser.newContext({ serviceWorkers: "allow" });
    const guest = await joinSession(
      guestContext,
      server,
      pass.secret,
      "Guest Pass visitor",
    );
    const canSeeSession = async () =>
      guest.evaluate(async (id) => {
        const response = await fetch("/api/sessions", { cache: "no-store" });
        const sessions = (await response.json()) as Array<{ id: string }>;
        return sessions.some((session) => session.id === id);
      }, roomId);
    await expect.poll(canSeeSession).toBe(true);

    const passCard = () =>
      share
        .locator("li")
        .filter({ has: page.getByText(label, { exact: true }) });
    const pauseResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/auth/passes/${pass.id}` &&
        response.request().method() === "PATCH",
    );
    await passCard()
      .getByRole("button", { name: "Pause", exact: true })
      .click();
    expect((await pauseResponse).status()).toBe(200);
    await expect(passCard().getByText("Paused", { exact: true })).toBeVisible();
    await expect.poll(canSeeSession).toBe(false);

    const deleteResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/auth/passes/${pass.id}` &&
        response.request().method() === "DELETE",
    );
    await passCard()
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    expect((await deleteResponse).status()).toBe(204);
    await expect(passCard()).toHaveCount(0);
  } finally {
    await guestContext?.close();
  }
});
