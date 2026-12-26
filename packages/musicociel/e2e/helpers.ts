import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import type { E2EServer } from "./fixtures.js";

export const desktopViewport = { width: 1280, height: 800 };
export const phoneViewport = { width: 390, height: 844 };

export interface CreatedGuestPass {
  id: string;
  label: string;
  grants: Array<{ scope: string; roles: string[] }>;
  secret: string;
}

export interface CreatedGuestPassFromUi {
  pass: CreatedGuestPass;
  share: Locator;
}

export function guestPassUrl(
  server: E2EServer,
  secret: string,
  display = false,
  baseUrl = server.localUrl,
): string {
  const url = new URL("/join", baseUrl);
  if (display) url.searchParams.set("display", "projector");
  url.hash = `p=${encodeURIComponent(secret)}`;
  return url.href;
}

export async function authenticateAsAdmin(
  page: Page,
  server: E2EServer,
  baseUrl = server.localUrl,
): Promise<void> {
  await server.authenticateContext(page.context());
  await page.goto(baseUrl);
}

export async function createAdminViaBootstrap(
  page: Page,
  server: E2EServer,
  {
    username,
    name,
    password,
  }: { username: string; name: string; password: string },
): Promise<void> {
  const bootstrapUrl = server.bootstrapUrl();
  if (!bootstrapUrl) throw new Error("Bootstrap invite not found");
  await page.goto(bootstrapUrl);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Display name").fill(name);
  await page.getByLabel("Password").fill(password);
  await page
    .getByRole("button", { name: "Create admin account", exact: true })
    .click();
  await expect(
    page.getByText("Account created and access granted.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  const origin = new URL(bootstrapUrl).origin;
  await page.waitForURL((url) => url.origin === origin && url.pathname === "/");
}

export async function signIn(
  page: Page,
  baseUrl: string,
  username: string,
  password: string,
): Promise<void> {
  await page.goto(`${baseUrl}/login`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

export async function openMoreMenu(page: Page): Promise<Locator> {
  const toggle = page.getByRole("button", { name: "More", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  const menu = page.locator("#header-more-menu");
  await expect(menu).toBeVisible();
  return menu;
}

export async function addUserViaAccess(
  page: Page,
  server: E2EServer,
  {
    username,
    name,
    password,
  }: { username: string; name: string; password: string },
): Promise<void> {
  await openAccessPage(page, server);
  await page.getByRole("button", { name: "Add user", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Add a user" });
  await drawer.getByLabel("Username").fill(username);
  await drawer.getByLabel("Display name").fill(name);
  await drawer.getByLabel("Password (at least 8 characters)").fill(password);
  await drawer.getByRole("button", { name: "Add user", exact: true }).click();
  await expect(drawer).toHaveCount(0);
}

export async function redeemGuestPass(
  page: Page,
  server: E2EServer,
  secret: string,
  baseUrl = server.localUrl,
): Promise<void> {
  await page.goto(guestPassUrl(server, secret, false, baseUrl));
  const continueLink = page.getByRole("link", {
    name: "Continue",
    exact: true,
  });
  await expect(continueLink).toBeVisible({ timeout: 15_000 });
  await continueLink.click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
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
  const visible = await dialog
    .waitFor({ state: "visible", timeout: 2_000 })
    .then(() => true)
    .catch(() => false);
  if (!visible) return;
  await dialog.locator("input").fill(name);
  await dialog.getByRole("button", { name: "Save name" }).click();
  await expect(dialog).toHaveCount(0);
}

export async function openAccessPage(
  page: Page,
  server: E2EServer,
): Promise<void> {
  await page.goto(server.localUrl);
  const menu = await openMoreMenu(page);
  await menu.getByRole("link", { name: "Access", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Users", exact: true }),
  ).toBeVisible();
}

export async function openLibraryActions(
  page: Page,
  name: string,
): Promise<void> {
  const librariesButton = page.getByRole("button", {
    name: "Libraries",
    exact: true,
  });
  if ((await librariesButton.getAttribute("aria-expanded")) !== "true")
    await librariesButton.click();
  await page
    .locator("summary")
    .filter({ hasText: `Actions for ${name}` })
    .click();
}

export async function selectSubjectByName(
  page: Page,
  placeholder: string,
  name: string,
): Promise<void> {
  const picker = page.getByPlaceholder(placeholder, { exact: true });
  await picker.fill(name);
  const option = page.getByRole("option").filter({ hasText: name }).first();
  await expect(option).toBeVisible();
  await option.click();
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

export async function createGuestPass(
  page: Page,
  {
    label,
    scope,
    roles,
    expiresInMinutes = 1440,
  }: {
    label: string;
    scope?: string;
    roles: string[];
    expiresInMinutes?: number;
  },
): Promise<CreatedGuestPass> {
  const current = new URL(page.url());
  const resolvedScope =
    scope ??
    (current.pathname.startsWith("/session/")
      ? `session:${decodeURIComponent(current.pathname.split("/")[2] ?? "")}`
      : current.pathname.startsWith("/lib/")
        ? `library:${decodeURIComponent(current.pathname.split("/")[2] ?? "")}`
        : "");
  if (!resolvedScope) throw new Error("Guest Pass scope is required");
  const response = await page.request.post(
    new URL("/api/auth/passes", current.origin).href,
    {
      data: {
        label,
        grants: [{ scope: resolvedScope, roles }],
        expiresInMinutes,
      },
    },
  );
  expect(response.status()).toBe(201);
  const data = (await response.json()) as {
    pass: {
      id: string;
      secret: string;
      grants: Array<{ scope: string; roles: string[] }>;
    };
  };
  return {
    id: data.pass.id,
    label,
    secret: data.pass.secret,
    grants: data.pass.grants,
  };
}

export async function createGuestPassFromUi(
  page: Page,
  { label, role }: { label: string; role: string },
): Promise<CreatedGuestPassFromUi> {
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Session", exact: true });
  await share.getByPlaceholder("Label (optional)").fill(label);
  await share.getByLabel("Guest role").selectOption(role);
  const createdResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/passes" &&
      response.request().method() === "POST",
  );
  await share
    .getByRole("button", { name: "Create Guest QR", exact: true })
    .click();
  const response = await createdResponse;
  expect(response.status()).toBe(201);
  const data = (await response.json()) as {
    pass: {
      id: string;
      secret: string;
      grants: Array<{ scope: string; roles: string[] }>;
    };
  };
  await expect(
    share.getByRole("img", { name: "Guest pass QR code" }),
  ).toBeVisible();
  return {
    pass: {
      id: data.pass.id,
      label,
      grants: data.pass.grants,
      secret: data.pass.secret,
    },
    share,
  };
}

export async function joinSession(
  context: BrowserContext,
  server: E2EServer,
  secret: string,
  name: string,
  options: { baseUrl?: string; display?: boolean } = {},
): Promise<Page> {
  const page = await context.newPage();
  await page.goto(
    guestPassUrl(server, secret, options.display, options.baseUrl),
  );
  const continueLink = page.getByRole("link", {
    name: "Continue",
    exact: true,
  });
  await expect(continueLink).toBeVisible({ timeout: 15_000 });
  await continueLink.click();
  if (options.display) {
    await page.waitForURL((url) => url.pathname === "/projector", {
      timeout: 15_000,
    });
    await setPseudo(page, name);
    await expect(page.locator(".projector-screen")).toBeVisible();
    await expect(
      page.locator('.projector-screen [role="status"][aria-label="Connected"]'),
    ).toBeVisible({ timeout: 30_000 });
  } else {
    await page.waitForURL((url) => url.pathname.startsWith("/session/"), {
      timeout: 15_000,
    });
    await setPseudo(page, name);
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
