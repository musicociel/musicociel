import type { BrowserContext, Page } from "@playwright/test";
import {
  appUrl,
  authenticateAsAdmin,
  createGuestPass,
  desktopViewport,
  gotoApp,
  joinSession,
  startSession,
} from "./helpers.js";
import { expect, test } from "./fixtures.js";

test("renders an ABC file as a paginated continuous score with display-mode fallback", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/score-song.abc"));

  const score = page.locator('[data-abc-score][data-abc-rendered="true"]');
  await expect(score).toBeVisible();
  await expect(page.locator("[data-abc-block]")).toHaveCount(0);
  const systemCount = await page.locator(".abc-score-system").count();
  expect(systemCount).toBeGreaterThan(1);

  const pageCount = Number(
    (await page.locator(".paged-view").getAttribute("data-page-count")) ?? "0",
  );
  expect(pageCount).toBeGreaterThan(1);
  await expect(score.locator("[data-index]")).toHaveCount(0);
  await score.locator(".abcjs-notehead").first().dispatchEvent("mousedown");
  await score.locator(".abcjs-notehead").first().dispatchEvent("mouseup");
  await expect(page.locator(".abcjs-note_selected")).toHaveCount(0);

  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/abc-score-mobile.png` });
  }

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Lyrics", exact: true }).click();
  await expect(page.locator("[data-abc-score]")).toHaveCount(0);
  await expect(
    page.locator(".lyric-segment").filter({ hasText: "Singing" }).first(),
  ).toBeVisible();
  expect(await page.locator(".chord-symbol").count()).toBe(0);

  await page
    .getByRole("button", { name: "Lyrics + chords", exact: true })
    .click();
  await expect(page.locator("[data-abc-score]")).toHaveCount(0);
  await expect(
    page.locator(".lyric-segment").filter({ hasText: "Singing" }).first(),
  ).toBeVisible();
  expect(await page.locator(".chord-symbol").count()).toBeGreaterThan(0);
  await expect(page.locator(".chord-symbol").first()).toHaveText("G");
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/abc-chords-mobile.png` });
  }

  await page.getByRole("button", { name: "Score", exact: true }).click();
  await expect(score).toBeVisible();
});

test("applies independent score zoom without horizontal clipping", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/score-song.abc"));

  const score = page.locator('[data-abc-score][data-abc-rendered="true"]');
  await expect(score).toBeVisible();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();

  const zoomValue = page.locator('[data-stepper-group="font"] output');
  await expect(zoomValue).toHaveText("100%");
  const currentNotehead = page
    .locator(".abc-score-system .abcjs-notehead")
    .first();
  await expect(currentNotehead).toBeVisible();
  const initialHeight = (await currentNotehead.boundingBox())?.height ?? 0;
  expect(initialHeight).toBeGreaterThan(0);

  const inspectScoreClipping = () =>
    page.evaluate(() => {
      const viewer = document.querySelector(".paged-view");
      const currentPage = viewer?.getAttribute("data-current-page");
      const systems = Array.from(
        document.querySelectorAll(".abc-score-system"),
      ).filter(
        (system) =>
          system instanceof HTMLElement &&
          system.dataset.pageIndex === currentPage,
      );
      let checked = 0;
      let clipped = 0;
      for (const system of systems) {
        const systemRect = system.getBoundingClientRect();
        for (const note of system.querySelectorAll(
          ".abcjs-notehead, .abcjs-title, .abcjs-composer",
        )) {
          const rect = note.getBoundingClientRect();
          if (rect.width === 0) continue;
          checked += 1;
          if (
            rect.left < systemRect.left - 1 ||
            rect.right > systemRect.right + 1
          )
            clipped += 1;
        }
      }
      return { checked, clipped };
    });
  const zoomIncrease = page.getByRole("button", {
    name: "Score size +10",
    exact: true,
  });
  const zoomDecrease = page.getByRole("button", {
    name: "Score size −10",
    exact: true,
  });
  for (let step = 0; step < 4; step += 1) await zoomDecrease.click();
  await expect(zoomValue).toHaveText("60%");
  await expect(zoomDecrease).toBeDisabled();
  await expect
    .poll(async () => (await inspectScoreClipping()).checked)
    .toBeGreaterThan(0);
  await expect.poll(async () => (await inspectScoreClipping()).clipped).toBe(0);

  for (let step = 0; step < 14; step += 1) await zoomIncrease.click();
  await expect(zoomValue).toHaveText("200%");
  await expect(zoomIncrease).toBeDisabled();
  await expect
    .poll(async () => (await currentNotehead.boundingBox())?.height ?? 0)
    .toBeGreaterThan(initialHeight * 1.5);
  expect(
    await page.evaluate(() => localStorage.getItem("musicociel.scoreZoom")),
  ).toBe("200");

  await expect
    .poll(async () => (await inspectScoreClipping()).checked)
    .toBeGreaterThan(0);
  await expect.poll(async () => (await inspectScoreClipping()).clipped).toBe(0);

  await page
    .getByRole("button", { name: "Lyrics + chords", exact: true })
    .click();
  await expect(zoomValue).toHaveText("24");
  await page.getByRole("button", { name: "Font size −2", exact: true }).click();
  await expect(zoomValue).toHaveText("22");
  expect(
    await page.evaluate(() => localStorage.getItem("musicociel.fontSize")),
  ).toBe("22");

  await page.getByRole("button", { name: "Score", exact: true }).click();
  await expect(zoomValue).toHaveText("200%");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => (await inspectScoreClipping()).checked)
    .toBeGreaterThan(0);
  await expect.poll(async () => (await inspectScoreClipping()).clipped).toBe(0);
});

test("shows extracted chords for an instrumental ABC in chords mode", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/instrumental.abc"),
  );
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Lyrics + chords", exact: true })
    .click();

  await expect(page.locator("[data-abc-score]")).toHaveCount(0);
  expect(
    await page.locator(".chords-only .chord-symbol").count(),
  ).toBeGreaterThan(0);
  await expect(page.locator(".chords-only .chord-symbol").first()).toHaveText(
    "C",
  );
});

test("edits an ABC file with a raw source editor and score preview", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/score-song.abc"));

  await expect(page.getByText("ABC notation", { exact: true })).toBeVisible();
  const sourceEditor = page.locator("textarea");
  await expect(sourceEditor).toHaveValue(/T:Systems In Motion/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
});

test("creates an ABC file from a .abc path in the song editor", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  let releaseLibraries!: () => void;
  const librariesGate = new Promise<void>((resolve) => {
    releaseLibraries = resolve;
  });
  await page.route("**/api/libraries", async (route) => {
    await librariesGate;
    await route.continue();
  });
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/new"));

  const format = page.getByLabel("Format");
  await expect(format).toBeVisible();
  await page.getByLabel("Path").fill("created-score.abc");
  releaseLibraries();
  await expect(format).toHaveValue("abc");
  await expect(page.locator("textarea")).toHaveValue(/^X:1/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/lib\/e2e\/song\/created-score\.abc$/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
});

test("renders an NWCTXT file as a score with lyrics and chords fallback", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/score-song.nwctxt"),
  );

  const score = page.locator('[data-abc-score][data-abc-rendered="true"]');
  await expect(score).toBeVisible();
  const noteheadCount = await score.locator(".abcjs-notehead").count();
  const systemCount = await score.locator(".abc-score-system").count();
  expect(noteheadCount).toBeGreaterThan(0);
  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/nwctxt-score.png` });
  }

  const lyricLineTexts = async () =>
    await page.locator(".song-line").evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.children)
          .map((child) =>
            child.classList.contains("song-space")
              ? (child.textContent ?? "")
              : (child.getAttribute("data-lyrics") ?? ""),
          )
          .join("")
          .replace(/\s+/gu, " ")
          .trim(),
      ),
    );
  const expectedLyricLines = [
    "Singing through the",
    "shimmering light",
    "",
    "Glory fills",
  ];

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Lyrics", exact: true }).click();
  await expect(page.locator("[data-abc-score]")).toHaveCount(0);
  expect(await lyricLineTexts()).toEqual(expectedLyricLines);
  expect(await page.locator(".chord-symbol").count()).toBe(0);

  await page
    .getByRole("button", { name: "Lyrics + chords", exact: true })
    .click();
  expect(await lyricLineTexts()).toEqual(expectedLyricLines);
  expect(await page.locator(".chord-symbol").count()).toBeGreaterThan(0);
  await expect(page.locator(".chord-symbol").first()).toHaveText("D");
  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/nwctxt-fallback-lines.png`,
    });
  }

  await page.getByRole("button", { name: "Score", exact: true }).click();
  await expect(score).toBeVisible();
  expect(await score.locator(".abcjs-notehead").count()).toBe(noteheadCount);
  expect(await score.locator(".abc-score-system").count()).toBe(systemCount);
});

test("edits an NWCTXT file with a raw source editor and score preview", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/edit/score-song.nwctxt"),
  );

  await expect(page.getByText("NWCTXT", { exact: true })).toBeVisible();
  const sourceEditor = page.locator("textarea");
  await expect(sourceEditor).toHaveValue(/^!NoteWorthyComposer\(2\.751\)/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  const source = await sourceEditor.inputValue();
  await sourceEditor.fill(
    source.replace('Title:"NWCTXT Score"', 'Title:"Edited NWCTXT"'),
  );
  await expect(page.locator("[data-editor-preview-header]")).toContainText(
    "Edited NWCTXT",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/lib\/e2e\/song\/score-song\.nwctxt$/u);
  await expect(page.locator("h1").first()).toHaveText("Edited NWCTXT");
});

test("creates an NWCTXT file from the explicit song format selector", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/edit/new"));

  await page.getByLabel("Format").selectOption("nwctxt");
  await expect(page.getByLabel("Format")).toHaveValue("nwctxt");
  await expect(page.getByLabel("Path")).toHaveAttribute(
    "placeholder",
    /\.nwctxt$/u,
  );
  await expect(page.locator("textarea")).toHaveValue(
    /^!NoteWorthyComposer\(2\.751\)/u,
  );
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/nwctxt-editor-create.png`,
    });
  }

  await page.getByLabel("Path").fill("created-nwctxt-score");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(
    /\/lib\/e2e\/song\/created-nwctxt-score\.nwctxt$/u,
  );
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
});

test("renders every tune in a multi-tune ABC file", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/song/multi-tune.abc"));

  const score = page.locator('[data-abc-score][data-abc-rendered="true"]');
  await expect(score).toBeVisible();
  await expect(score).toContainText("First Tune");
  await expect(score).toContainText("Second Tune");
  const tuneRanges = await score
    .locator(".abc-score-tune")
    .evaluateAll((tunes) =>
      tunes.map((tune) =>
        Array.from(tune.querySelectorAll(".abc-score-system")).map(
          (system) => ({
            start: Number(system.getAttribute("data-score-start")),
            end: Number(system.getAttribute("data-score-end")),
          }),
        ),
      ),
    );
  expect(tuneRanges).toHaveLength(2);
  expect(tuneRanges[0]?.length).toBeGreaterThan(0);
  expect(tuneRanges[1]?.length).toBeGreaterThan(0);
  expect(
    Math.min(...tuneRanges[1]!.map((range) => range.start)),
  ).toBeGreaterThan(Math.max(...tuneRanges[0]!.map((range) => range.end)));
  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/abc-score-desktop.png` });
  }
});

test("synchronizes a stable live score position across differently paginated clients", async ({
  browser,
  page,
  server,
}) => {
  const leader = page;
  const contexts: BrowserContext[] = [];
  const selectScoreMode = async (target: Page) => {
    await target
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    await target.getByRole("button", { name: "Score", exact: true }).click();
    await target
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    await expect(
      target.locator('[data-abc-score][data-abc-rendered="true"]'),
    ).toBeVisible();
  };
  const expectSharedLivePosition = async (follower: Page) => {
    const leaderLive = leader.locator(".abc-score-system.abc-score-live");
    const followerLive = follower.locator(".abc-score-system.abc-score-live");
    await expect(leaderLive).toHaveCount(1);
    await expect(followerLive).toHaveCount(1);
    const position = await leaderLive.getAttribute("data-live-position");
    expect(position).toBeTruthy();
    await expect(followerLive).toHaveAttribute(
      "data-live-position",
      position ?? "",
    );
    const followerPage = follower.locator(".session-song .paged-view");
    await expect
      .poll(async () => {
        const currentPage =
          await followerPage.getAttribute("data-current-page");
        const livePage = await followerLive.getAttribute("data-page-index");
        return currentPage !== null && currentPage === livePage;
      })
      .toBe(true);
  };

  try {
    await leader.setViewportSize({ width: 700, height: 560 });
    await authenticateAsAdmin(leader, server);
    await startSession(
      leader,
      server,
      "Score cursor leader",
      server.localUrl,
      "score.setlist.musicociel",
      "Systems In Motion",
    );
    await selectScoreMode(leader);
    await expect
      .poll(async () =>
        leader.locator(".abc-score-system[data-score-start]").count(),
      )
      .toBeGreaterThan(1);

    const followPass = await createGuestPass(leader, {
      label: "Score cursor follower",
      roles: ["follower"],
    });
    const followerContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 520, height: 500 },
    });
    contexts.push(followerContext);
    const follower = await joinSession(
      followerContext,
      server,
      followPass.secret,
      "Score cursor follower",
      { currentSongText: "Systems In Motion" },
    );
    await selectScoreMode(follower);
    await expect
      .poll(async () =>
        follower.locator(".abc-score-system[data-score-start]").count(),
      )
      .toBeGreaterThan(1);
    await expect(
      follower.locator('.abc-score-system[role="button"]'),
    ).toHaveCount(0);

    const visibleLeaderSystems = leader.locator(
      '.abc-score-system[role="button"]:not([aria-hidden])',
    );
    await expect
      .poll(async () => visibleLeaderSystems.count())
      .toBeGreaterThan(1);
    await visibleLeaderSystems.nth(1).click();
    await expectSharedLivePosition(follower);
    const initialPosition = await leader
      .locator(".abc-score-system.abc-score-live")
      .getAttribute("data-live-position");

    await leader.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await leader.keyboard.press("PageDown");
    await expect
      .poll(async () =>
        leader
          .locator(".abc-score-system.abc-score-live")
          .getAttribute("data-live-position"),
      )
      .not.toBe(initialPosition);
    await expectSharedLivePosition(follower);
    const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
    if (screenshotDir) {
      await leader.screenshot({
        path: `${screenshotDir}/abc-live-score-cursor.png`,
      });
    }

    const followerPaged = follower.locator(".session-song .paged-view");
    const currentPage = Number(
      await followerPaged.getAttribute("data-current-page"),
    );
    const pageCount = Number(
      await followerPaged.getAttribute("data-page-count"),
    );
    const browseForward = currentPage + 1 < pageCount;
    await follower
      .getByRole("button", {
        name: browseForward ? "Next page" : "Previous page",
        exact: true,
      })
      .click();
    await expect(
      follower.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();
    await follower
      .getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      })
      .click();
    await expect(
      follower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
    await expectSharedLivePosition(follower);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
