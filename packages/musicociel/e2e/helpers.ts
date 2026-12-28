import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { appLink } from "../src/core/app-link.js";
import type { E2EServer } from "./fixtures.js";

export const desktopViewport = { width: 1280, height: 800 };
export const phoneViewport = { width: 390, height: 844 };

function appUrlForTarget(
  target: string,
  currentUrl = "http://localhost",
): string {
  const url = new URL(target, currentUrl);
  const isAbsolute =
    /^[a-z][a-z\d+.-]*:/iu.test(target) &&
    (url.protocol === "http:" || url.protocol === "https:");
  const isHashRoute =
    url.hash.startsWith("#/") && (isAbsolute || target.startsWith("#/"));
  const isBasePath =
    !url.search &&
    !url.hash &&
    ["/", "/musicociel", "/musicociel/"].includes(url.pathname);

  if (isHashRoute || (isBasePath && (isAbsolute || target.startsWith("/"))))
    return url.href;

  throw new Error(
    `gotoApp only accepts hash app URLs, /, and the static base: ${target}`,
  );
}

function logicalAppUrl(url: URL): URL {
  const logical = new URL(url);
  if (!url.hash.startsWith("#/")) return logical;
  const [routePart = "", paramsPart = ""] = url.hash.slice(2).split("#", 2);
  logical.pathname = routePart ? `/${routePart}` : "/";
  logical.search = paramsPart;
  logical.hash = "";
  return logical;
}

export function appHref(
  route: string,
  params?: Record<string, string>,
): string {
  return appLink("", route, params).slice(1);
}

export function appUrl(
  base: string,
  route: string,
  params?: Record<string, string>,
): string {
  return appLink(base, route, params);
}

export function appPath(url: string): string {
  return logicalAppUrl(new URL(url)).pathname;
}

export async function gotoApp(
  page: Page,
  target: string,
  options?: Parameters<Page["goto"]>[1],
): Promise<void> {
  const currentUrl =
    page.url() === "about:blank" ? "http://localhost" : page.url();
  const appUrl = appUrlForTarget(target, currentUrl);
  if (
    page.url() === "about:blank" ||
    new URL(currentUrl).origin !== new URL(appUrl).origin
  ) {
    await page.goto(appUrl, options);
    return;
  }
  const linkId = `__e2e_navigation_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  await page.evaluate(
    ({ href, id }) => {
      const link = document.createElement("a");
      link.href = href;
      link.id = id;
      link.setAttribute("aria-hidden", "true");
      link.tabIndex = -1;
      link.style.position = "fixed";
      link.style.top = "0";
      link.style.left = "0";
      link.style.width = "1px";
      link.style.height = "1px";
      link.style.zIndex = "2147483647";
      document.body.append(link);
    },
    { href: appUrl, id: linkId },
  );
  try {
    await page.locator(`#${linkId}`).click({ force: true });
    await page.waitForURL(appUrl, {
      ...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
      waitUntil: "commit",
    });
  } finally {
    if (!page.isClosed())
      await page.evaluate(
        (id) => document.querySelector(`[id="${id}"]`)?.remove(),
        linkId,
      );
  }
}

export async function expectAppUrl(
  page: Page,
  expected: string | RegExp,
  options?: { timeout?: number },
): Promise<void> {
  await expect(page).toHaveURL((url) => {
    if (expected instanceof RegExp)
      return expected.test(url.href) || expected.test(logicalAppUrl(url).href);
    return url.href === appUrlForTarget(expected, url.href);
  }, options);
}

export async function waitForAppUrl(
  page: Page,
  expected: string | RegExp | ((url: URL) => boolean),
  options?: {
    timeout?: number;
    waitUntil?: "commit" | "domcontentloaded" | "load" | "networkidle";
  },
): Promise<void> {
  await page.waitForURL((url) => {
    if (typeof expected === "function") return expected(logicalAppUrl(url));
    if (expected instanceof RegExp)
      return expected.test(url.href) || expected.test(logicalAppUrl(url).href);
    return url.href === appUrlForTarget(expected, url.href);
  }, options);
}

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
  const base = new URL(baseUrl);
  const basePath =
    base.pathname === "/"
      ? base.origin
      : `${base.origin}${base.pathname.replace(/\/+$/u, "")}`;
  return appLink(basePath, "/join", {
    p: secret,
    ...(display ? { display: "projector" } : {}),
  });
}

export async function authenticateAsAdmin(
  page: Page,
  server: E2EServer,
  baseUrl = server.localUrl,
): Promise<void> {
  await server.authenticateContext(page.context());
  await gotoApp(page, baseUrl);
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
  await gotoApp(page, bootstrapUrl);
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
  await waitForAppUrl(
    page,
    (url) => url.origin === origin && url.pathname === "/",
  );
}

export async function signIn(
  page: Page,
  baseUrl: string,
  username: string,
  password: string,
): Promise<void> {
  if (page.url() !== "about:blank") {
    const moreToggle = page.getByRole("button", { name: "More", exact: true });
    if ((await moreToggle.getAttribute("aria-expanded")) === "true")
      await page.keyboard.press("Escape");
  }
  await gotoApp(page, appUrl(baseUrl, "/login"));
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
  await drawer.getByLabel("Password (optional)").fill(password);
  await drawer.getByRole("button", { name: "Add user", exact: true }).click();
  await expect(drawer).toHaveCount(0);
}

export async function redeemGuestPass(
  page: Page,
  server: E2EServer,
  secret: string,
  baseUrl = server.localUrl,
): Promise<void> {
  await gotoApp(page, guestPassUrl(server, secret, false, baseUrl));
  const continueLink = page.getByRole("link", {
    name: "Continue",
    exact: true,
  });
  await expect(continueLink).toBeVisible({ timeout: 15_000 });
  await continueLink.click();
  await waitForAppUrl(page, (url) => url.pathname === "/", { timeout: 15_000 });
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
  await page.getByRole("button", { name: "Add song", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole("searchbox");
  await input.fill(searchText);
  const result = dialog.locator("li").filter({ hasText: searchText }).first();
  await expect(result).toBeVisible();
  await result.getByRole("button", { name: /Add to/ }).click();
  await page.keyboard.press("Escape");
}

export async function closeSessionShare(page: Page): Promise<void> {
  const close = page.getByRole("link", {
    name: "Close people and sharing",
    exact: true,
  });
  if (!(await close.isVisible())) return;
  await close.click();
  await expect(close).toHaveCount(0);
}

export async function openSessionPanel(page: Page): Promise<void> {
  await closeSessionShare(page);
  const toggle = page.locator('nav button[aria-controls="session-panel"]');
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export async function openSessionShare(page: Page): Promise<void> {
  await openSessionPanel(page);
  await page
    .getByRole("button", { name: "People & sharing", exact: true })
    .click();
  await page.getByRole("tab", { name: "Share", exact: true }).click();
}

export async function closeSessionPanel(page: Page): Promise<void> {
  await closeSessionShare(page);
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
  await gotoApp(page, server.localUrl);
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
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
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
  await gotoApp(
    page,
    appUrl(baseUrl, "/session/new", { library: "e2e", setlist: setlist }),
  );
  await setPseudo(page, name);
  await waitForConnection(page, true);
  await waitForCurrentSong(page, currentSongText);
  const roomId = appPath(page.url()).split("/").at(-1);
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
  const currentPath = appPath(page.url());
  const resolvedScope =
    scope ??
    (currentPath.startsWith("/session/")
      ? `session:${decodeURIComponent(currentPath.split("/")[2] ?? "")}`
      : currentPath.startsWith("/lib/")
        ? `library:${decodeURIComponent(currentPath.split("/")[2] ?? "")}`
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
  await openSessionShare(page);
  const share = page.getByRole("main");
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
  await gotoApp(
    page,
    guestPassUrl(server, secret, options.display, options.baseUrl),
  );
  const continueLink = page.getByRole("link", {
    name: "Continue",
    exact: true,
  });
  await expect(continueLink).toBeVisible({ timeout: 15_000 });
  await continueLink.click();
  if (options.display) {
    await waitForAppUrl(page, (url) => url.pathname === "/projector", {
      timeout: 15_000,
    });
    await setPseudo(page, name);
    await expect(page.locator(".projector-screen")).toBeVisible();
    await expect(
      page.locator('.projector-screen [role="status"][aria-label="Connected"]'),
    ).toBeVisible({ timeout: 30_000 });
  } else {
    await waitForAppUrl(page, (url) => url.pathname.startsWith("/session/"), {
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

export async function answerConfirmDialog(
  page: Page,
  title: string,
  button: string,
): Promise<void> {
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  await dialog.getByRole("button", { name: button, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}
