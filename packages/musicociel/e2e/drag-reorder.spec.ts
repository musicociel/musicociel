import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  openSessionPanel,
  startSession,
} from "./helpers.js";

const setlistRoute = "/lib/e2e/setlist/e2e.setlist.musicociel";

const order = (rows: Locator) =>
  rows.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-setlist-entry")),
  );

async function center(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Element is not visible");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function startMouseDrag(page: Page, row: Locator) {
  const start = await center(row.locator("[data-drag-handle]"));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  return start;
}

async function mouseDrag(page: Page, row: Locator, target: Locator) {
  const start = await startMouseDrag(page, row);
  const end = await center(target);
  await page.mouse.move(start.x, end.y + (end.y > start.y ? 5 : -5), {
    steps: 5,
  });
  await expect(row).toHaveAttribute("data-dragging", "true");
  await expect(target).toHaveAttribute("data-drop", /before|after/u);
  await page.mouse.up();
}

test("setlist songs are reordered by dragging their handle", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await gotoApp(page, appUrl(server.localUrl, setlistRoute));
  const rows = page.locator(".plan-row");
  await expect(rows.first()).toBeVisible();
  const before = await order(rows);
  expect(before.length).toBeGreaterThan(1);
  const reversedPair = [before[1], before[0], ...before.slice(2)];

  await mouseDrag(page, rows.nth(0), rows.nth(1));
  await expect.poll(() => order(rows)).toEqual(reversedPair);
  await expect(page.locator("[data-drop], [data-dragging]")).toHaveCount(0);

  await mouseDrag(page, rows.nth(1), rows.nth(0));
  await expect.poll(() => order(rows)).toEqual(before);

  await mouseDrag(page, rows.nth(0), rows.nth(1));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect.poll(() => order(rows)).toEqual(reversedPair);
});

test("session songs are dragged in the drawer, scrolling it, and Escape cancels", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await startSession(page, server, "Drag and drop");
  await openSessionPanel(page);
  const panel = page.getByRole("dialog", { name: "Session", exact: true });
  const rows = panel.locator(".plan-row");
  await expect(rows.nth(1)).toBeVisible();
  const before = await order(rows);
  const moved = [...before.slice(1), before[0]];

  const start = await startMouseDrag(page, rows.first());
  await page.mouse.move(start.x, start.y + 200, { steps: 5 });
  await expect(rows.first()).toHaveAttribute("data-dragging", "true");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-dragging]")).toHaveCount(0);
  expect(await order(rows)).toEqual(before);

  await page.setViewportSize({ width: 390, height: 260 });
  const lastRowBottom = async () => {
    const box = await rows.last().boundingBox();
    return box ? box.y + box.height : 0;
  };
  expect(await lastRowBottom()).toBeGreaterThan(260);
  const origin = await startMouseDrag(page, rows.first());
  await page.mouse.move(origin.x, 255, { steps: 5 });
  await expect.poll(lastRowBottom).toBeLessThan(240);
  await page.mouse.up();
  await expect.poll(() => order(rows)).toEqual(moved);

  await page.reload();
  await openSessionPanel(page);
  await expect.poll(() => order(rows)).toEqual(moved);
});

test("touch reorders after a long press on the handle only", async ({
  browser,
  server,
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 780 },
  });
  try {
    await server.authenticateContext(context);
    const page = await context.newPage();
    await gotoApp(page, appUrl(server.localUrl, setlistRoute));
    const rows = page.locator(".plan-row");
    await expect(rows.first()).toBeVisible();
    const before = await order(rows);
    const cdp = await context.newCDPSession(page);
    const touch = (
      type: "touchStart" | "touchMove" | "touchEnd",
      point?: { x: number; y: number },
    ) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: point ? [point] : [],
      });
    const handle = await center(rows.first().locator("[data-drag-handle]"));
    const target = await center(rows.nth(1));
    const end = { x: handle.x, y: target.y + 5 };

    await touch("touchStart", handle);
    await touch("touchMove", end);
    await touch("touchEnd");
    await expect(page.locator("[data-dragging]")).toHaveCount(0);
    expect(await order(rows)).toEqual(before);

    await touch("touchStart", handle);
    await expect(rows.first()).toHaveAttribute("data-dragging", "true");
    await touch("touchMove", end);
    await expect(rows.nth(1)).toHaveAttribute("data-drop", "after");
    await touch("touchEnd");
    await expect
      .poll(() => order(rows))
      .toEqual([before[1], before[0], ...before.slice(2)]);
  } finally {
    await context.close();
  }
});
