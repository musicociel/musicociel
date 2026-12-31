import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { appUrl, chooseComboboxOption, gotoApp } from "./helpers.js";

async function menu(page: Page, item: string) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: item, exact: true }).click();
}

async function downloadFrom(page: Page) {
  const downloading = page.waitForEvent("download");
  await page
    .getByRole("dialog", { name: "Download" })
    .getByRole("button", { name: "Download", exact: true })
    .click();
  const download = await downloading;
  return {
    name: download.suggestedFilename(),
    text: await readFile(await download.path(), "utf8"),
  };
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "showSaveFilePicker", {
      value: undefined,
      configurable: true,
    });
  });
});

test("downloads a song converted or unchanged", async ({ page, server }) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await menu(page, "Download");
  const original = await downloadFrom(page);
  expect(original.name).toBe("amazing-grace.cho");
  expect(original.text).toBe(
    await readFile(
      join(server.dataDir, "..", "library", "amazing-grace.cho"),
      "utf8",
    ),
  );

  await menu(page, "Download");
  await page
    .getByRole("dialog", { name: "Download" })
    .getByRole("combobox", { name: "Format" })
    .selectOption("opensong");
  const converted = await downloadFrom(page);
  expect(converted.name).toBe("amazing-grace.opensong");
  expect(converted.text).toContain("<song>");
});

test("downloads a setlist with its songs inline", async ({ page, server }) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await menu(page, "Download");
  await page.getByLabel("Include songs (inline)").check();
  const file = await downloadFrom(page);
  expect(file.name).toBe("e2e.setlist.musicociel");
  expect(file.text).toContain("leadsheet:");
  expect(file.text).not.toContain("extends:");
});

test("converts in the editor into a new file", async ({ page, server }) => {
  const path = join(server.dataDir, "..", "library", "amazing-grace.cho");
  const before = await readFile(path, "utf8");
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/edit/amazing-grace.cho"),
  );
  const source = page.getByRole("textbox", { name: "Source" });
  await expect(source).toHaveValue(before);
  const format = page.getByRole("combobox", { name: "Format" });

  await format.selectOption("opensong");
  await expect(source).toHaveValue(/<song>/u);
  await expect(page.getByLabel("File path")).toHaveValue(
    "amazing-grace.opensong",
  );
  await format.selectOption("chordpro");
  await expect(source).toHaveValue(before);
  await expect(page.getByLabel("File path")).toHaveCount(0);

  await format.selectOption("opensong");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/song\/amazing-grace\.opensong$/u);
  expect(
    await readFile(
      join(server.dataDir, "..", "library", "amazing-grace.opensong"),
      "utf8",
    ),
  ).toContain("<song>");
  expect(await readFile(path, "utf8")).toBe(before);
});

test("warns about lossy conversion and converts while copying", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit"));
  await page
    .getByRole("textbox", { name: "Source" })
    .fill("{title: Lossy}\n{start_of_tab}\ne|---|\n{end_of_tab}\n");
  await page.getByRole("combobox", { name: "Format" }).selectOption("opensong");
  await expect(
    page.getByText("Kept as comments only: tab blocks"),
  ).toBeVisible();
  await page.getByLabel("File path").fill("lossy");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/song\/lossy\.opensong$/u);

  await menu(page, "Copy to library");
  const dialog = page.getByRole("dialog", { name: "Copy to library" });
  await chooseComboboxOption(dialog, "Target library", "Local");
  await dialog
    .getByRole("combobox", { name: "Format" })
    .selectOption("chordpro");
  await expect(dialog.getByLabel("File path")).toHaveValue("lossy.cho");
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByText("Copied to Local.")).toBeVisible();

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/local:library/edit/lossy.cho"),
  );
  await expect(page.getByRole("textbox", { name: "Source" })).toHaveValue(
    /\{title: Lossy\}/u,
  );
});
