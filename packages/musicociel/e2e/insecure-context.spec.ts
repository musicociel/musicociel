import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  openAccessPage,
  openLibraryActions,
  gotoApp,
  clickPopup,
} from "./helpers.js";

test("access pickers work without secure-context-only browser APIs", async ({
  context,
  page,
  server,
}) => {
  await context.addInitScript(() => {
    delete (Crypto.prototype as any).randomUUID;
    delete (Navigator.prototype as any).clipboard;
  });

  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await authenticateAsAdmin(page, server);
  expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");
  expect(await page.evaluate(() => typeof navigator.clipboard)).toBe(
    "undefined",
  );

  const expectNoPageErrors = async () => {
    expect(pageErrors, pageErrors.join("\n")).toEqual([]);
    await expect(page.getByText(/Internal Error/i)).toHaveCount(0);
  };

  const groupName = "Insecure Context Group";
  await openAccessPage(page, server);
  await gotoApp(page, `${server.localUrl}/auth/groups`);
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await page.getByPlaceholder("Group name", { exact: true }).fill(groupName);
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: new RegExp(groupName, "u") }),
  ).toBeVisible();
  await expectNoPageErrors();

  await gotoApp(page, `${server.localUrl}/auth/invites`);
  await page
    .getByRole("button", { name: "Create invite", exact: true })
    .click();
  await page
    .getByLabel("Invite label", { exact: true })
    .fill("Picker regression");
  await page.getByPlaceholder("Search groups", { exact: true }).fill(groupName);
  await page
    .getByRole("checkbox", { name: new RegExp(groupName, "u") })
    .check();
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.waitForURL(/\/auth\/invites\/[^/]+/u);
  await expect(page.locator("input[readonly]").first()).toBeVisible();
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(page.getByText("Copied", { exact: true })).toBeVisible();
  await expectNoPageErrors();

  await gotoApp(page, `${server.localUrl}/auth/groups`);
  await page.getByRole("link", { name: new RegExp(groupName, "u") }).click();
  const memberPicker = page.getByRole("combobox", { name: "Add member" });
  await memberPicker.fill("admin");
  await expect(page.getByRole("listbox", { name: "Add member" })).toBeVisible();
  await expectNoPageErrors();

  await gotoApp(page, `${server.localUrl}/auth/devices`);
  await page
    .getByRole("button", { name: "Create device", exact: true })
    .click();
  await page
    .getByLabel("Device label", { exact: true })
    .fill("Insecure device");
  await page
    .locator("form")
    .first()
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.waitForURL(/\/auth\/devices\/[^/]+/u);
  await page.getByPlaceholder("Search groups", { exact: true }).fill(groupName);
  await page
    .getByRole("checkbox", { name: new RegExp(groupName, "u") })
    .check();
  await page.getByRole("button", { name: "Save access", exact: true }).click();
  await page
    .getByRole("button", { name: "Generate pairing link", exact: true })
    .click();
  await expect(page.locator("input[readonly]").first()).toBeVisible();
  await expectNoPageErrors();

  await gotoApp(page, server.localUrl);
  await openLibraryActions(page, "e2e");
  const accessPage = await clickPopup(
    page,
    page.getByRole("menuitem", { name: "Manage access", exact: true }),
  );
  await expect(
    accessPage.getByRole("heading", { name: "Add access", exact: true }),
  ).toBeVisible();
  const picker = accessPage.getByPlaceholder(
    "Search users, groups or devices",
    {
      exact: true,
    },
  );
  await picker.fill(groupName);
  await accessPage
    .getByRole("option", { name: new RegExp(groupName, "u") })
    .click();
  await expect(
    accessPage.getByRole("radio", { name: "Viewer", exact: true }),
  ).toBeVisible();
  await expectNoPageErrors();
});
