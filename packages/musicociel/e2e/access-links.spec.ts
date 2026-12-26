import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  appPath,
  authenticateAsAdmin,
  createGuestPassFromUi,
  joinSession,
  openMoreMenu,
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
    const roomId = appPath(page.url()).split("/").at(-1);
    if (!roomId) throw new Error("Session did not receive a room id");

    const label = "E2E guest pass lifecycle";
    const { pass, share } = await createGuestPassFromUi(page, {
      label,
      role: "operator",
    });
    expect(pass.grants).toEqual([
      { scope: `session:${roomId}`, roles: ["operator"] },
    ]);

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
    await expect(passCard()).not.toContainText("Invalid Date");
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
    await expect(share.locator('img[src^="data:"]')).toHaveCount(0);
    await expect(share.locator("input[readonly]")).toHaveCount(0);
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

    const deletedLabel = "E2E guest pass deleted";
    const { pass: deletedPass, share: deletedShare } =
      await createGuestPassFromUi(page, {
        label: deletedLabel,
        role: "operator",
      });
    const deletedPassCard = () =>
      deletedShare
        .locator("li")
        .filter({ has: page.getByText(deletedLabel, { exact: true }) });
    await expect(deletedShare.locator('img[src^="data:"]')).toBeVisible();
    const removeCreatedPass = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/auth/passes/${deletedPass.id}` &&
        response.request().method() === "DELETE",
    );
    await deletedPassCard()
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    expect((await removeCreatedPass).status()).toBe(204);
    await expect(deletedShare.locator('img[src^="data:"]')).toHaveCount(0);
    await expect(deletedShare.locator("input[readonly]")).toHaveCount(0);
  } finally {
    await guestContext?.close();
  }
});

test("a guest can leave pass access from the More menu", async ({
  browser,
  page,
  server,
}) => {
  let guestContext: BrowserContext | undefined;
  try {
    await authenticateAsAdmin(page, server);
    const roomId = await startSession(page, server, "Guest pass leave");
    const { pass } = await createGuestPassFromUi(page, {
      label: "E2E guest pass leave",
      role: "follower",
    });
    guestContext = await browser.newContext({ serviceWorkers: "allow" });
    const guest = await joinSession(
      guestContext,
      server,
      pass.secret,
      "Guest pass leave visitor",
    );
    const canSeeSession = async () =>
      guest.evaluate(async (id) => {
        const response = await fetch("/api/sessions", { cache: "no-store" });
        if (!response.ok) return false;
        const sessions = (await response.json()) as Array<{ id: string }>;
        return sessions.some((session) => session.id === id);
      }, roomId);
    await expect.poll(canSeeSession).toBe(true);

    await openMoreMenu(guest);
    const leavePass = guest.getByRole("button", {
      name: "Leave guest pass",
      exact: true,
    });
    await expect(leavePass).toBeVisible();
    const leaveResponse = guest.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/pass" &&
        response.request().method() === "DELETE",
    );
    await Promise.all([
      guest.waitForNavigation({ waitUntil: "domcontentloaded" }),
      leavePass.click(),
    ]);
    expect((await leaveResponse).status()).toBe(204);
    await expect.poll(canSeeSession).toBe(false);
  } finally {
    await guestContext?.close();
  }
});
