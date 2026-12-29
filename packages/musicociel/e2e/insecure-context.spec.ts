import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  openAccessPage,
  openLibraryActions,
  gotoApp,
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
  await page.getByRole("button", { name: "Groups", exact: true }).click();
  await page.getByPlaceholder("Group name", { exact: true }).fill(groupName);
  await page.getByRole("button", { name: "New group", exact: true }).click();
  await expect(
    page.locator("article").filter({ hasText: groupName }),
  ).toBeVisible();
  await expectNoPageErrors();

  await page.getByRole("button", { name: "Invites", exact: true }).click();
  await page
    .getByLabel("Invite label", { exact: true })
    .fill("Picker regression");
  await page.getByRole("checkbox", { name: groupName, exact: true }).check();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator('img[src^="data:"]')).toBeVisible();
  await expect(page.locator("input[readonly]").first()).toBeVisible();
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(page.getByText("Copied", { exact: true })).toBeVisible();
  await expectNoPageErrors();

  await page.getByRole("button", { name: "Groups", exact: true }).click();
  const group = page.locator("article").filter({ hasText: groupName });
  await group.getByRole("combobox", { name: "Add member" }).click();
  await expect(
    group.getByRole("listbox", { name: "Add member" }),
  ).toBeVisible();
  await expectNoPageErrors();

  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await page
    .getByLabel("Device label", { exact: true })
    .fill("Insecure device");
  await page.getByRole("checkbox", { name: groupName, exact: true }).check();
  await page.getByRole("button", { name: "Pair device", exact: true }).click();
  await expect(page.locator('img[src^="data:"]')).toBeVisible();
  await expectNoPageErrors();

  await gotoApp(page, server.localUrl);
  await openLibraryActions(page, "e2e");
  await page.getByRole("menuitem", { name: "Access", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Access management", exact: true }),
  ).toBeVisible();
  const picker = page.getByPlaceholder("Search users, groups or devices", {
    exact: true,
  });
  await picker.fill(groupName);
  await page.getByRole("option", { name: new RegExp(groupName, "u") }).click();
  await expect(
    page.getByRole("radio", { name: "Viewer", exact: true }),
  ).toBeVisible();
  await expectNoPageErrors();
});
