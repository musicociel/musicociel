import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.js";
import { appUrl, openAccessPage, gotoApp } from "./helpers.js";

const screenshots = process.env.MUSICOCIEL_UI_SHOTS;

test("hides password recovery when mail is unavailable", async ({
  anonymousServer,
  page,
}) => {
  const response = await page.request.get(
    `${anonymousServer.localUrl}/api/config`,
  );
  expect((await response.json()).mail).toBe(false);

  await gotoApp(page, appUrl(anonymousServer.localUrl, "/login"));
  await expect(
    page.getByRole("button", { name: "Forgot password?", exact: true }),
  ).toHaveCount(0);
});

async function capture(page: import("@playwright/test").Page, name: string) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name) });
}

function mailToken(raw: string, purpose: "verify" | "reset"): string {
  const [headers = "", ...body] = raw.split(/\r?\n\r?\n/u);
  const encoding = headers.match(
    /content-transfer-encoding:\s*([\w-]+)/iu,
  )?.[1];
  const encodedBody = body.join("\n");
  const text =
    encoding?.toLowerCase() === "base64"
      ? Buffer.from(encodedBody.replace(/\s+/gu, ""), "base64").toString("utf8")
      : encoding?.toLowerCase() === "quoted-printable"
        ? encodedBody
            .replace(/=\r?\n/gu, "")
            .replace(/=([0-9a-f]{2})/giu, (_match, hex: string) =>
              String.fromCharCode(Number.parseInt(hex, 16)),
            )
        : encodedBody;
  const match = text.match(new RegExp(`#${purpose}=([A-Za-z0-9_-]{43})`, "u"));
  if (!match?.[1]) throw new Error(`No ${purpose} token in captured e-mail`);
  return match[1];
}

test("creates passwordless accounts and supports password recovery by e-mail", async ({
  browser,
  page,
  mailEnabledServer,
  smtpCapture,
}) => {
  const server = mailEnabledServer;
  await openAccessPage(page, server);
  const apiConfig = await page.request.get(`${server.localUrl}/api/config`);
  expect((await apiConfig.json()).mail, server.output()).toBe(true);
  await page.getByRole("button", { name: "Users", exact: true }).click();
  await page.getByRole("button", { name: "Add user", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Add a user" });
  await drawer.getByLabel("Username").fill("reset-member");
  await drawer.getByLabel("Display name").fill("Reset Member");
  await drawer.getByLabel("E-mail address").fill("reset-member@example.test");
  await capture(page, "add-user-without-password.png");
  await drawer.getByRole("button", { name: "Add user", exact: true }).click();
  await expect(drawer).toHaveCount(0);

  await expect
    .poll(() => smtpCapture.messages.length, { timeout: 10_000 })
    .toBe(1);
  expect(smtpCapture.messages[0]).toContain("set your password");
  expect(mailToken(smtpCapture.messages[0]!, "reset")).toBeTruthy();
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  try {
    const memberRow = page
      .locator("article")
      .filter({ hasText: "Reset Member" });
    await memberRow.locator("summary[aria-label='More user actions']").click();
    await memberRow
      .getByRole("button", { name: "Create set-password link" })
      .click();
    const linkDialog = page.getByRole("dialog", {
      name: "Set or reset password",
    });
    await expect(linkDialog).toBeVisible();
    await capture(page, "set-password-link-dialog.png");
    const setPasswordLink = await linkDialog.locator("code").innerText();
    await gotoApp(memberPage, setPasswordLink);
    await expect(
      memberPage.getByLabel("New password (at least 8 characters)"),
    ).toBeVisible();
    await memberPage
      .getByLabel("New password (at least 8 characters)")
      .fill("initial-reset-password");
    await memberPage
      .getByRole("button", { name: "Set new password", exact: true })
      .click();
    await expect(
      memberPage.getByText("Password updated. You can now sign in.", {
        exact: true,
      }),
    ).toBeVisible();

    await gotoApp(memberPage, appUrl(server.localUrl, "/login"));
    await memberPage.getByLabel("Username").fill("reset-member");
    await memberPage.getByLabel("Password").fill("initial-reset-password");
    await memberPage
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(
      memberPage.getByRole("button", { name: "Sign out", exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      memberRow.getByText("E-mail not verified", { exact: true }).first(),
    ).toBeVisible();

    await gotoApp(
      memberPage,
      appUrl(server.localUrl, "/login", { manage: "1" }),
    );
    const resendVerification = memberPage.getByRole("button", {
      name: "Resend verification e-mail",
      exact: true,
    });
    await expect(resendVerification).toBeVisible();
    await resendVerification.click();
    await expect
      .poll(() => smtpCapture.messages.length, { timeout: 10_000 })
      .toBe(2);
    const verifyToken = mailToken(smtpCapture.messages[1]!, "verify");
    const verificationPage = await memberContext.newPage();
    await gotoApp(
      verificationPage,
      appUrl(server.localUrl, "/login", { verify: verifyToken }),
    );
    await expect(
      verificationPage.locator("section").getByRole("status"),
    ).toHaveText("Your e-mail address is verified.");
    await verificationPage.close();

    await gotoApp(
      memberPage,
      appUrl(server.localUrl, "/login", { manage: "1" }),
    );
    await memberPage
      .getByRole("button", { name: "Sign out", exact: true })
      .click();
    await expect(
      memberPage.getByRole("button", {
        name: "Forgot password?",
        exact: true,
      }),
    ).toBeVisible();
    await memberPage
      .getByRole("button", { name: "Forgot password?", exact: true })
      .click();
    await capture(memberPage, "forgot-password-form.png");
    await memberPage.getByLabel("Username or e-mail").fill("reset-member");
    await memberPage
      .getByRole("button", { name: "Send reset link", exact: true })
      .click();
    await expect(
      memberPage.getByText(
        "If an eligible account exists, we’ll send a password reset link.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect
      .poll(() => smtpCapture.messages.length, { timeout: 10_000 })
      .toBe(3);
    const resetToken = mailToken(smtpCapture.messages[2]!, "reset");
    await gotoApp(
      memberPage,
      appUrl(server.localUrl, "/login", { reset: resetToken }),
    );
    await expect(
      memberPage.getByLabel("New password (at least 8 characters)"),
    ).toBeVisible();
    await capture(memberPage, "password-reset-form.png");
    await memberPage
      .getByLabel("New password (at least 8 characters)")
      .fill("recovered-password");
    await memberPage
      .getByRole("button", { name: "Set new password", exact: true })
      .click();
    await expect(
      memberPage.getByText("Password updated. You can now sign in.", {
        exact: true,
      }),
    ).toBeVisible();
    await memberPage.getByLabel("Username").fill("reset-member");
    await memberPage.getByLabel("Password").fill("recovered-password");
    await memberPage
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(
      memberPage.getByRole("button", { name: "More" }),
    ).toBeVisible();
  } finally {
    await memberContext.close();
  }
});
