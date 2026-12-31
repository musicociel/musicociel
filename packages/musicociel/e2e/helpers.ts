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

  const isAuthPath = url.pathname.startsWith("/auth/");
  if (
    isHashRoute ||
    (isBasePath && (isAbsolute || target.startsWith("/"))) ||
    (isAuthPath && (isAbsolute || target.startsWith("/")))
  )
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
  if (route === "/login" || route === "/join" || route.startsWith("/auth/")) {
    const authRoute =
      route === "/login"
        ? "/auth/login"
        : route === "/join"
          ? "/auth/join"
          : route;
    const url = new URL(`${base.replace(/\/+$/u, "")}${authRoute}`);
    for (const [key, value] of Object.entries(params ?? {}))
      url.searchParams.set(key, value);
    return url.href;
  }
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
  if (page.url() === appUrl) return;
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
    const navigation = page.waitForURL(appUrl, {
      ...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
      waitUntil: "commit",
    });
    await page.locator(`#${linkId}`).click({ force: true });
    await navigation;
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
    const expectedUrl = appUrlForTarget(expected, url.href);
    return (
      url.href === expectedUrl ||
      logicalAppUrl(url).href === logicalAppUrl(new URL(expectedUrl)).href
    );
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
    const expectedUrl = appUrlForTarget(expected, url.href);
    return (
      url.href === expectedUrl ||
      logicalAppUrl(url).href === logicalAppUrl(new URL(expectedUrl)).href
    );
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
  const url = new URL(`${basePath}/auth/join`);
  url.searchParams.set("p", secret);
  if (display) url.searchParams.set("display", "projector");
  return url.href;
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
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page
    .getByRole("button", { name: "Create an account", exact: true })
    .click();
  await expect(
    page.getByText("Access granted.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  const origin = new URL(bootstrapUrl).origin;
  await waitForAppUrl(
    page,
    (url) => url.origin === origin && url.pathname === "/",
  );
}

export async function submitSignIn(
  page: Page,
  baseUrl: string,
  username: string,
  password: string,
): Promise<void> {
  await page.goto(`${baseUrl}/auth/login`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

export async function signIn(
  page: Page,
  baseUrl: string,
  username: string,
  password: string,
): Promise<void> {
  await submitSignIn(page, baseUrl, username, password);
  await waitForAppUrl(page, (url) => url.pathname === "/", {
    timeout: 15_000,
  });
}

export async function chooseComboboxOption(
  container: Locator,
  label: string,
  option: string,
): Promise<void> {
  await container
    .getByRole("combobox", { name: label, exact: true })
    .fill(option);
  await container
    .getByRole("option", {
      name: new RegExp(
        `^${option.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
        "u",
      ),
    })
    .click();
}

export async function clickPopup(page: Page, locator: Locator): Promise<Page> {
  const popupPromise = page.waitForEvent("popup");
  await locator.click();
  const popup = await popupPromise;
  await popup.waitForLoadState("domcontentloaded");
  return popup;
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
): Promise<string> {
  await server.authenticateContext(page.context());
  const response = await page
    .context()
    .request.post(`${server.localUrl}/api/auth/users`, {
      data: { username, name, password },
    });
  expect(response.ok(), `create user ${username}`).toBe(true);
  const body = (await response.json()) as { id: string };
  return body.id;
}

export async function redeemGuestPass(
  page: Page,
  server: E2EServer,
  secret: string,
  baseUrl = server.localUrl,
): Promise<void> {
  await gotoApp(page, guestPassUrl(server, secret, false, baseUrl));
  const continueButton = page.getByRole("link", {
    name: "Continue",
    exact: true,
  });
  await expect(continueButton).toBeVisible({ timeout: 15_000 });
  await continueButton.click();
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

export async function closeSessionActivity(page: Page): Promise<void> {
  const close = page.getByRole("link", {
    name: "Close displays and participants",
    exact: true,
  });
  if (!(await close.isVisible())) return;
  await close.click();
  await expect(close).toHaveCount(0);
}

export async function openSessionPanel(page: Page): Promise<void> {
  await closeSessionActivity(page);
  const toggle = page.locator('nav button[aria-controls="session-panel"]');
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export async function openSessionActivity(page: Page): Promise<void> {
  await openSessionPanel(page);
  await page
    .getByRole("link", { name: "Displays & participants", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Session activity", exact: true }),
  ).toBeVisible();
}

export async function closeSessionPanel(page: Page): Promise<void> {
  await closeSessionActivity(page);
  const toggle = page.locator('nav button[aria-controls="session-panel"]');
  if ((await toggle.getAttribute("aria-expanded")) === "true") {
    const dialog = page.getByRole("dialog", { name: "Session", exact: true });
    await dialog.locator("header").getByRole("button").click();
    await expect(dialog).toHaveCount(0);
  }
}

export async function setPseudo(page: Page, name: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Device name" });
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
  await server.authenticateContext(page.context());
  const origin = new URL(server.localUrl).origin;
  await page.goto(`${origin}/auth/access`, { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("link", { name: "Users", exact: true }),
  ).toBeVisible();
}

export async function openLibraryActions(
  page: Page,
  name: string,
): Promise<void> {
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

export async function openAuthAccessPage(
  page: Page,
  scope: string,
): Promise<void> {
  const origin = new URL(page.url()).origin;
  await page.goto(`${origin}/auth/access/${encodeURIComponent(scope)}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(
    page.getByRole("heading", { name: "Add access", exact: true }),
  ).toBeVisible();
}

export async function createGuestPassFromUi(
  page: Page,
  { label, role }: { label: string; role: string },
): Promise<CreatedGuestPassFromUi> {
  const current = page.url();
  const currentUrl = new URL(current);
  const sessionMatch = /\/session\/([^/]+)(?:\/manage)?(?:$|[?#])/u.exec(
    currentUrl.pathname + currentUrl.hash,
  );
  const accessMatch = /\/auth\/access\/([^/]+)/u.exec(currentUrl.pathname);
  const scope = sessionMatch
    ? `session:${decodeURIComponent(sessionMatch[1]!)}`
    : accessMatch
      ? decodeURIComponent(accessMatch[1]!)
      : (currentUrl.searchParams.get("scope") ?? "");
  if (!scope.startsWith("session:"))
    throw new Error(`Not on a session or session access page: ${current}`);
  const origin = new URL(page.url()).origin;
  await page.goto(
    `${origin}/auth/temporary-access?scope=${encodeURIComponent(scope)}`,
    { waitUntil: "domcontentloaded" },
  );
  const share = page.getByRole("main");
  await expect(
    share.getByRole("heading", { name: "Temporary access", exact: true }),
  ).toBeVisible();
  const labelInput = share.getByLabel("Temporary access label", {
    exact: true,
  });
  if ((await labelInput.count()) === 0) {
    await share
      .getByRole("button", { name: "Create temporary access", exact: true })
      .click();
  }
  await labelInput.fill(label);
  await share
    .locator("label")
    .filter({ hasText: new RegExp(role, "iu") })
    .first()
    .click();
  const createdResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/passes" &&
      response.request().method() === "POST",
  );
  await share.getByRole("button", { name: "Create", exact: true }).click();
  const response = await createdResponse;
  expect(response.status()).toBe(201);
  await expect(page).toHaveURL(/\/auth\/temporary-access\/[^/]+/u);
  const id = decodeURIComponent(
    new URL(page.url()).pathname.split("/").at(-1) ?? "",
  );
  expect(id).not.toBe("");
  await share.getByText("QR code", { exact: true }).click();
  await expect(share.locator('img[src^="data:"]')).toBeVisible();
  const link = await share.locator("input[readonly]").first().inputValue();
  const secret = new URL(link).searchParams.get("p");
  expect(secret).toBeTruthy();
  return {
    pass: {
      id,
      label,
      grants: [{ scope, roles: [role] }],
      secret: secret!,
    },
    share,
  };
}

export async function joinSession(
  context: BrowserContext,
  server: E2EServer,
  secret: string,
  name: string,
  options: {
    baseUrl?: string;
    display?: boolean;
    currentSongText?: RegExp | string;
  } = {},
): Promise<Page> {
  const page = await context.newPage();
  await gotoApp(
    page,
    guestPassUrl(server, secret, options.display, options.baseUrl),
  );
  const continueButton = page.getByRole("link", {
    name: "Continue",
    exact: true,
  });
  await expect(continueButton).toBeVisible({ timeout: 15_000 });
  await continueButton.click();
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
    await waitForCurrentSong(page, options.currentSongText);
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
  const evaluateFit = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      const buttonsFit = Array.from(
        document.querySelectorAll<HTMLButtonElement>("button"),
      ).every((button) => {
        if (!button.getClientRects().length) return true;
        const bounds = button.getBoundingClientRect();
        return bounds.left >= -1 && bounds.right <= window.innerWidth + 1;
      });
      const offenders = Array.from(document.querySelectorAll("body *"))
        .map((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            tag: element.tagName,
            className: String(element.getAttribute("class") ?? ""),
            text: element.textContent?.trim().slice(0, 60) ?? "",
            left: Math.round(bounds.left),
            right: Math.round(bounds.right),
          };
        })
        .filter((item) => item.right > window.innerWidth + 1 || item.left < -1)
        .slice(0, 12);
      const result = {
        fits: root.scrollWidth <= window.innerWidth && buttonsFit,
        innerWidth: window.innerWidth,
        rootScrollWidth: root.scrollWidth,
        offenders,
      };
      (window as unknown as { __pageFitDebug?: typeof result }).__pageFitDebug =
        result;
      return result.fits;
    });
  try {
    await expect.poll(evaluateFit).toBe(true);
  } catch (cause) {
    const debug = await page.evaluate(
      () => (window as unknown as { __pageFitDebug?: unknown }).__pageFitDebug,
    );
    throw new Error(`Page does not fit viewport: ${JSON.stringify(debug)}`, {
      cause,
    });
  }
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
