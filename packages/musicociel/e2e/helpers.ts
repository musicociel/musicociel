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
  grants?: Array<{ scope: string; rights: string[] }>;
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

async function enterAccessManager(page: Page): Promise<() => Promise<void>> {
  const previousUrl = page.url();
  const current = new URL(previousUrl);
  const createButton = page.getByRole("button", {
    name: "Create access link",
    exact: true,
  });
  if (!current.pathname.startsWith("/devices")) {
    const embedded = await createButton
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (embedded) return async () => {};
  }
  const scope =
    (current.pathname === "/devices"
      ? current.searchParams.get("scope")
      : "") ||
    (current.pathname.startsWith("/session/")
      ? `session:${decodeURIComponent(current.pathname.split("/")[2] ?? "")}`
      : current.pathname.startsWith("/lib/")
        ? `library:${decodeURIComponent(current.pathname.split("/")[2] ?? "")}`
        : "");
  const target = new URL("/devices", current.origin);
  if (current.pathname === "/devices") {
    target.search = current.search;
  } else if (scope) {
    target.searchParams.set("scope", scope);
  }
  if (target.href !== current.href) await page.goto(target.href);
  await expect(
    page.getByRole("tab", { name: "Links", exact: true }),
  ).toBeVisible();
  return async () => {
    if (target.href !== current.href) await page.goto(previousUrl);
  };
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
    scope,
    preset,
    maxUses,
    expires,
    rights,
    additionalGrants = [],
  }: {
    label: string;
    scope?: string;
    preset?: string;
    maxUses?: number;
    expires?: number;
    rights?: string[];
    additionalGrants?: Array<{ scope: string; rights: string[] }>;
  },
): Promise<CreatedAccessLink> {
  const returnToOrigin = await enterAccessManager(page);
  await page.getByRole("button", { name: "Create access link" }).click();
  const dialog = page.getByRole("dialog", { name: "Create access link" });
  const presetControl = dialog.getByLabel(/Link (?:preset|type)/u);
  if (scope)
    await dialog
      .getByLabel("Scope", { exact: true })
      .first()
      .selectOption(scope);
  if (preset) {
    await expect(presetControl).toBeVisible();
    await presetControl.selectOption(preset);
    await expect(presetControl).toHaveValue(preset);
    if (preset === "slides")
      await expect(
        dialog.getByLabel("Set current slide", { exact: true }),
      ).toBeChecked();
  }
  await dialog.getByLabel("Link name").fill(label);
  for (const grant of additionalGrants) {
    await dialog.getByRole("button", { name: /Add (?:access|scope)/u }).click();
    const scopeControls = dialog.getByLabel("Scope", { exact: true });
    await scopeControls.last().selectOption(grant.scope);
  }
  const grantRights = [
    rights,
    ...additionalGrants.map((grant) => grant.rights),
  ];
  if (grantRights.some((value) => value)) {
    const rows = dialog.locator("fieldset section");
    for (let index = 0; index < grantRights.length; index++) {
      const selectedRights = grantRights[index];
      if (!selectedRights) continue;
      const row = rows.nth(index);
      const scope = await row.getByLabel("Scope", { exact: true }).inputValue();
      const labels: Record<string, string> = {
        edit: "Edit library",
        createSessions: "Create sessions",
        view: "View",
        setSong: "Set current song",
        setSlide: "Set current slide",
        editPlan: "Edit plan",
        listParticipants: "List participants",
        admin: scope.startsWith("session:")
          ? "Manage session access"
          : scope.startsWith("library:")
            ? "Administer library"
            : "Administer server",
      };
      for (const shouldBeSelected of [false, true]) {
        for (const [right, labelText] of Object.entries(labels)) {
          if (selectedRights.includes(right) !== shouldBeSelected) continue;
          const checkbox = row.getByLabel(labelText, { exact: true });
          if (!(await checkbox.count()) || (await checkbox.isDisabled()))
            continue;
          if (shouldBeSelected && !(await checkbox.isChecked()))
            await checkbox.check();
          else if (!shouldBeSelected && (await checkbox.isChecked()))
            await checkbox.uncheck();
        }
      }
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
      grants?: unknown;
      secret?: unknown;
    };
  };
  const secret = result.secret ?? result.link?.secret;
  if (typeof secret !== "string")
    throw new Error("Link creation returned no secret");
  const link: CreatedAccessLink = {
    label,
    secret,
    grants: Array.isArray(result.link?.grants)
      ? (result.link.grants as Array<{
          scope: string;
          rights: string[];
        }>)
      : [],
    rights: Array.isArray(result.link?.grants)
      ? (result.link.grants as Array<{ rights: string[] }>).flatMap(
          (grant) => grant.rights,
        )
      : [],
  };
  if (typeof result.link?.id === "string") link.id = result.link.id;
  await expect(
    page
      .getByRole("listitem")
      .filter({ has: page.getByText(label, { exact: true }) }),
  ).toBeVisible();
  await returnToOrigin();
  return link;
}

export async function revokeAccessLink(
  page: Page,
  label: string,
): Promise<void> {
  const returnToOrigin = await enterAccessManager(page);
  const card = page
    .locator("li")
    .filter({ has: page.getByText(label, { exact: true }) });
  await card.getByRole("button", { name: "Revoke link" }).click();
  const dialog = page.getByRole("dialog", { name: "Revoke link" });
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
  await returnToOrigin();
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
