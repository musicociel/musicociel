import { expect, test } from "./fixtures.js";
import {
  authenticateAsAdmin,
  openAccessPage,
  openLibraryActions,
  selectSubjectByName,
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
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await expect(page.getByText(groupName, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Invites", exact: true }).click();
  await page.getByRole("button", { name: "New invite", exact: true }).click();
  await expectNoPageErrors();
  const inviteDrawer = page.getByRole("dialog", { name: "New invite" });
  await inviteDrawer.getByLabel("Invite label").fill("Picker regression");
  await selectSubjectByName(page, "Find a group", groupName);
  await expectNoPageErrors();
  await inviteDrawer
    .getByRole("button", { name: "Create invite", exact: true })
    .click();
  await expect(inviteDrawer.locator("code")).toBeVisible();
  await expectNoPageErrors();

  await openAccessPage(page, server);
  await page.getByRole("button", { name: "Groups", exact: true }).click();
  const group = page.locator("article").filter({ hasText: groupName });
  await group.getByRole("button", { name: "Members", exact: true }).click();
  await group
    .getByPlaceholder("Add a person or device", { exact: true })
    .click();
  await expect(
    group.getByRole("listbox", { name: "Add a person or device" }),
  ).toBeVisible();
  await expectNoPageErrors();

  await openAccessPage(page, server);
  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await page.getByRole("button", { name: "Pair device", exact: true }).click();
  const pairingDrawer = page.getByRole("dialog", { name: "Pair device" });
  await pairingDrawer
    .getByRole("button", { name: "Band Tablet", exact: true })
    .click();
  await selectSubjectByName(page, "Find a group", groupName);
  await expectNoPageErrors();

  await page.goto(server.localUrl);
  await openLibraryActions(page, "e2e");
  await page.getByRole("menuitem", { name: "Access", exact: true }).click();
  const accessDrawer = page.getByRole("dialog", { name: "Access: e2e" });
  await selectSubjectByName(page, "Find a person, group, or device", groupName);
  await expect(
    accessDrawer.getByRole("button", { name: "Grant access", exact: true }),
  ).toBeVisible();
  await expectNoPageErrors();
});
