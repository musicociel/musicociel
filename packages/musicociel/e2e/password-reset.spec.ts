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
  const match = text.match(
    new RegExp(`[?&]${purpose}=([A-Za-z0-9_-]{43})`, "u"),
  );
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
  await gotoApp(page, `${server.localUrl}/auth/users`);
  await page.getByRole("button", { name: "Create user", exact: true }).click();
  await page.getByLabel("Username", { exact: true }).fill("reset-member");
  await page.getByLabel("Display name", { exact: true }).fill("Reset Member");
  await page
    .getByLabel("E-mail", { exact: true })
    .fill("reset-member@example.test");
  await capture(page, "add-user-without-password.png");
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(page.getByRole("link", { name: /Reset Member/u })).toBeVisible();
  await page.getByRole("link", { name: /Reset Member/u }).click();
  await expect(
    page.getByRole("heading", { name: "Reset Member", exact: true }),
  ).toBeVisible();

  await expect
    .poll(() => smtpCapture.messages.length, { timeout: 10_000 })
    .toBe(1);
  expect(smtpCapture.messages[0]).toContain("set your password");
  expect(mailToken(smtpCapture.messages[0]!, "reset")).toBeTruthy();
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  try {
    await page
      .getByRole("button", { name: "Create password link", exact: true })
      .click();
    await expect(page.locator("input[readonly]").first()).toBeVisible();
    await capture(page, "set-password-link-dialog.png");
    const setPasswordLink = await page
      .locator("input[readonly]")
      .first()
      .inputValue();
    await memberPage.goto(setPasswordLink);
    await expect(
      memberPage.getByLabel("New password", { exact: true }),
    ).toBeVisible();
    await memberPage
      .getByLabel("New password", { exact: true })
      .fill("initial-reset-password");
    await memberPage
      .getByLabel("Confirm password", { exact: true })
      .fill("initial-reset-password");
    await memberPage
      .getByRole("button", { name: "Set new password", exact: true })
      .click();
    await expect(
      memberPage.getByText("Password updated. You can now sign in.", {
        exact: true,
      }),
    ).toBeVisible();

    await memberPage.goto(`${server.localUrl}/auth/login`);
    await memberPage.getByLabel("Username").fill("reset-member");
    await memberPage.getByLabel("Password").fill("initial-reset-password");
    await memberPage
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(
      memberPage.getByRole("button", { name: "More", exact: true }),
    ).toBeVisible();

    await memberPage.goto(`${server.localUrl}/auth/account`);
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
    await verificationPage.goto(
      `${server.localUrl}/auth/login?verify=${encodeURIComponent(verifyToken)}`,
    );
    await expect(verificationPage.getByRole("status").first()).toHaveText(
      "Your e-mail address is verified.",
    );
    await verificationPage.close();

    await memberPage.goto(`${server.localUrl}/auth/account`);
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
    await memberPage
      .getByLabel(/Username/, { exact: false })
      .fill("reset-member");
    await memberPage
      .getByRole("button", { name: "Send reset link", exact: true })
      .click();
    await expect(
      memberPage.getByText(
        "If this account exists, a reset link has been sent.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect
      .poll(() => smtpCapture.messages.length, { timeout: 10_000 })
      .toBe(3);
    const resetToken = mailToken(smtpCapture.messages[2]!, "reset");
    await memberPage.goto(
      `${server.localUrl}/auth/login?reset=${encodeURIComponent(resetToken)}`,
    );
    await expect(
      memberPage.getByLabel("New password", { exact: true }),
    ).toBeVisible();
    await capture(memberPage, "password-reset-form.png");
    await memberPage
      .getByLabel("New password", { exact: true })
      .fill("recovered-password");
    await memberPage
      .getByLabel("Confirm password", { exact: true })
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
