import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import type { E2EServer } from "./fixtures.js";

export const desktopViewport = { width: 1280, height: 800 };
export const phoneViewport = { width: 390, height: 844 };

export interface CreatedAccessLink {
  id?: string;
  label: string;
  rights: string[];
  secret: string;
}

export function accessLinkUrl(
  server: E2EServer,
  secret: string,
  display = false,
  baseUrl = server.localUrl,
): string {
  const url = new URL("/join", baseUrl);
  if (display) url.searchParams.set("display", "projector");
  url.hash = `s=${encodeURIComponent(secret)}`;
  return url.href;
}

export async function redeemServerLink(
  page: Page,
  server: E2EServer,
  secret: string,
  baseUrl = server.localUrl,
): Promise<void> {
  const homeNavigation = page.waitForURL((url) => url.pathname === "/", {
    timeout: 15_000,
  });
  await page.goto(accessLinkUrl(server, secret, false, baseUrl));
  await expect(
    page.getByRole("heading", { name: "Access granted.", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await homeNavigation;
}

export async function waitForConnection(
  page: Page,
  connected: boolean,
): Promise<void> {
  await expect(page.locator(".session-topbar")).toHaveAttribute(
    "data-connected",
    String(connected),
    { timeout: 60_000 },
  );
}

export async function waitForCurrentSong(
  page: Page,
  text?: RegExp | string,
): Promise<void> {
  const lines = page.locator(".session-song .song-line");
  if (text === undefined) {
    await expect(lines.first()).toBeVisible({ timeout: 30_000 });
    return;
  }
  const matches = (value: string) =>
    typeof text === "string" ? value.includes(text) : text.test(value);
  await expect
    .poll(
      async () =>
        (await lines.allTextContents()).some(matches) ||
        matches((await page.locator(".session-topbar h1").textContent()) ?? ""),
      { timeout: 30_000 },
    )
    .toBe(true);
}

export async function selectSong(
  page: Page,
  searchText: string,
): Promise<void> {
  const picker = page.getByRole("combobox", { name: "Choose a song" });
  await picker.fill(searchText);
  const option = page
    .getByRole("option")
    .filter({ hasText: searchText })
    .first();
  await expect(option).toBeVisible();
  await option.click();
}

export async function openSessionPanel(page: Page): Promise<void> {
  const toggle = page.locator('nav button[aria-controls="session-panel"]');
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export async function closeSessionPanel(page: Page): Promise<void> {
  const toggle = page.locator('nav button[aria-controls="session-panel"]');
  if ((await toggle.getAttribute("aria-expanded")) === "true") {
    const dialog = page.getByRole("dialog", { name: "Session", exact: true });
    await dialog.locator("header").getByRole("button").click();
    await expect(dialog).toHaveCount(0);
  }
}

export async function setPseudo(page: Page, name: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Your name" });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.locator("input").fill(name);
  await dialog.getByRole("button", { name: "Save name" }).click();
  await expect(dialog).toHaveCount(0);
}

export async function openAccessLinks(
  page: Page,
  server: E2EServer,
): Promise<void> {
  await page.goto(server.localUrl);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("link", { name: "Access", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "Links", exact: true }),
  ).toBeVisible();
}

export async function startSession(
  page: Page,
  server: E2EServer,
  name: string,
  baseUrl = server.localUrl,
  setlist = "e2e.setlist.musicociel",
  currentSongText?: RegExp | string,
): Promise<string> {
  await page.goto(
    `${baseUrl}/session/new?library=e2e&setlist=${encodeURIComponent(setlist)}`,
  );
  await setPseudo(page, name);
  await waitForConnection(page, true);
  await waitForCurrentSong(page, currentSongText);
  const roomId = new URL(page.url()).pathname.split("/").at(-1);
  if (!roomId) throw new Error("Session creation returned no room id");
  return roomId;
}

export async function createAccessLink(
  page: Page,
  {
    label,
    preset,
    maxUses,
    expires,
    rights,
  }: {
    label: string;
    preset?: string;
    maxUses?: number;
    expires?: number;
    rights?: string[];
  },
): Promise<CreatedAccessLink> {
  await page.getByRole("button", { name: "Create access link" }).click();
  const dialog = page.getByRole("dialog", { name: "Create access link" });
  if (preset) await dialog.getByLabel("Link type").selectOption(preset);
  await dialog.getByLabel("Link name").fill(label);
  if (rights) {
    const labels: Record<string, string> = {
      admin: "Administer server",
      edit: "Edit library",
      createSessions: "Create sessions",
      view: "View",
      setSong: "Set current song",
      setSlide: "Set current slide",
      editPlan: "Edit plan",
      listParticipants: "List participants",
      manageRights: "Manage rights",
      share: "Share links",
    };
    for (const [right, labelText] of Object.entries(labels)) {
      const checkbox = dialog.getByLabel(labelText, { exact: true });
      if (!(await checkbox.count())) continue;
      if (rights.includes(right)) await checkbox.check();
      else if (await checkbox.isChecked()) await checkbox.uncheck();
    }
  }
  if (maxUses !== undefined)
    await dialog.getByLabel("Maximum uses").fill(String(maxUses));
  if (expires !== undefined)
    await dialog.getByLabel("Expires").selectOption(String(expires));
  const [response] = await Promise.all([
    page.waitForResponse(
      (item) =>
        new URL(item.url()).pathname === "/api/auth/links" &&
        item.request().method() === "POST",
    ),
    dialog.getByRole("button", { name: "Create", exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  const result = (await response.json()) as {
    secret?: unknown;
    link?: {
      id?: unknown;
      scope?: unknown;
      rights?: unknown;
      secret?: unknown;
    };
  };
  const secret = result.secret ?? result.link?.secret;
  if (typeof secret !== "string")
    throw new Error("Link creation returned no secret");
  const link: CreatedAccessLink = {
    label,
    secret,
    rights: Array.isArray(result.link?.rights)
      ? result.link.rights.filter(
          (right): right is string => typeof right === "string",
        )
      : [],
  };
  if (typeof result.link?.id === "string") link.id = result.link.id;
  await expect(page.locator("li").filter({ hasText: label })).toBeVisible();
  return link;
}

export async function revokeAccessLink(
  page: Page,
  label: string,
  removeAccess: boolean,
): Promise<void> {
  const card = page
    .locator("li")
    .filter({ has: page.getByText(label, { exact: true }) });
  await card.getByRole("button", { name: "Revoke link" }).click();
  const dialog = page.getByRole("dialog", { name: "Revoke link" });
  const remove = dialog.getByLabel("Also remove access granted by this link", {
    exact: true,
  });
  if (removeAccess) await remove.check();
  const [response] = await Promise.all([
    page.waitForResponse(
      (item) =>
        new URL(item.url()).pathname.startsWith("/api/auth/links/") &&
        item.request().method() === "DELETE",
    ),
    dialog.getByRole("button", { name: "Revoke", exact: true }).click(),
  ]);
  expect([204, 200]).toContain(response.status());
  await expect(card).toHaveCount(0);
}

export async function joinSession(
  context: BrowserContext,
  server: E2EServer,
  secret: string,
  name: string,
  options: { baseUrl?: string; display?: boolean } = {},
): Promise<Page> {
  const page = await context.newPage();
  const sessionNavigation = page.waitForURL(
    (url) => url.pathname.startsWith("/session/"),
    { timeout: 15_000 },
  );
  await page.goto(
    accessLinkUrl(server, secret, options.display, options.baseUrl),
  );
  await expect(
    page.getByRole("heading", { name: "Access granted.", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await sessionNavigation;
  await setPseudo(page, name);
  if (options.display) {
    await expect(page.locator(".projector-screen")).toBeVisible();
    await expect(
      page.locator('.projector-screen [role="status"][aria-label="Connected"]'),
    ).toBeVisible({ timeout: 30_000 });
  } else {
    await waitForConnection(page, true);
    await waitForCurrentSong(page);
  }
  return page;
}

export async function waitForServiceWorkerControl(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            "serviceWorker" in navigator &&
            Boolean(navigator.serviceWorker.controller),
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}

export async function addSongToSessionPlan(
  page: Page,
  searchText: string,
): Promise<void> {
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Songs", exact: true }).click();
  await page.getByRole("button", { name: "Add song", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill(searchText);
  const result = search.locator("li").filter({ hasText: searchText }).first();
  await expect(result).toBeVisible();
  await result.getByRole("button", { name: "Add to plan" }).click();
  await expect(search).toHaveCount(0);
}

export async function expectPageFits(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.documentElement;
        const buttonsFit = Array.from(
          document.querySelectorAll<HTMLButtonElement>("button"),
        ).every((button) => {
          if (!button.getClientRects().length) return true;
          const bounds = button.getBoundingClientRect();
          return bounds.left >= -1 && bounds.right <= window.innerWidth + 1;
        });
        return root.scrollWidth <= window.innerWidth && buttonsFit;
      }),
    )
    .toBe(true);
}

export async function expectChecked(locator: Locator): Promise<void> {
  await expect(locator).toBeChecked({ timeout: 15_000 });
}
