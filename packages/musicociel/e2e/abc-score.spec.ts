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

test("highlights and exposes unambiguous instrumental score regions in live sessions", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await startSession(
    page,
    server,
    "Instrumental score leader",
    server.localUrl,
    "instrumental.setlist.musicociel",
    "Instrumental Chords",
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Score", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
  await expect
    .poll(async () => page.locator(".abc-score-slide-music").count())
    .toBeGreaterThan(0);
  await expect(
    page.locator('.abc-score-note-candidate[role="button"]').first(),
  ).toBeVisible();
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
  for (const ranges of tuneRanges) {
    expect(ranges.some((range) => range.end > range.start)).toBe(true);
  }
  const screenshotDir = process.env.MUSICOCIEL_ABC_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/abc-score-desktop.png` });
  }
});

test("synchronizes slides in later ABC tunes using tune-relative positions", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await authenticateAsAdmin(page, server);
  await startSession(
    page,
    server,
    "Multi-tune score leader",
    server.localUrl,
    "multi-tune-live.setlist.musicociel",
    "Multi Tune Live",
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Score", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page
    .locator('tspan[data-slide-section="1"]', { hasText: "second" })
    .first()
    .click();
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-system.abc-score-live")
        .first()
        .getAttribute("data-live-slide-section"),
    )
    .toBe("1");
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-slide-text")
        .evaluateAll((items) => items.map((item) => item.textContent)),
    )
    .toContain("second");
  await expect(
    page.locator(".abc-score-slide-text").filter({ hasText: "first" }),
  ).toHaveCount(0);
});

test("splits ABC text slides at empty lyric lines in live sessions", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await startSession(
    page,
    server,
    "ABC slide leader",
    server.localUrl,
    "score-nwctxt.setlist.musicociel",
    "NWCTXT Score",
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Lyrics + chords", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();

  const slides = page.locator(".session-song .song-section");
  await expect(slides).toHaveCount(2);
  await expect(slides.nth(0)).toContainText("Singing through the");
  await expect(slides.nth(0)).toContainText("shimmering light");
  await expect(slides.nth(0)).not.toContainText("Glory fills");
  await expect(slides.nth(1)).toContainText("Glory fills");
  await expect(slides.nth(1)).not.toContainText("Singing through the");

  await slides.nth(1).click();
  await expect(slides.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(slides.nth(0)).not.toHaveAttribute("aria-current", "true");
});

test("multi-voice live scores keep system ranges ordered and page navigation responsive", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 520, height: 500 });
  await authenticateAsAdmin(page, server);
  await startSession(
    page,
    server,
    "Multi-voice score leader",
    server.localUrl,
    "multi-voice-score.setlist.musicociel",
    "Multi Voice Score",
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Score", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  const ranges = await page
    .locator(".abc-score-system[data-score-start]")
    .evaluateAll((systems) =>
      systems.map((system) => ({
        start: Number(system.getAttribute("data-score-start")),
        end: Number(system.getAttribute("data-score-end")),
      })),
    );
  expect(ranges.length).toBeGreaterThan(1);
  for (let index = 1; index < ranges.length; index += 1) {
    expect(ranges[index]!.start).toBeGreaterThanOrEqual(ranges[index - 1]!.end);
  }

  const paged = page.locator(".session-song .paged-view");
  await expect
    .poll(async () => Number(await paged.getAttribute("data-page-count")))
    .toBeGreaterThan(1);
  await expect(paged).toHaveAttribute("data-current-page", "0");
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(paged).toHaveAttribute("data-current-page", "1");
});

test("synchronizes lyrics from non-reference voices in multi-voice scores", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await authenticateAsAdmin(page, server);
  await startSession(
    page,
    server,
    "Voice sync leader",
    server.localUrl,
    "voice-sync.setlist.musicociel",
    "Voice Sync",
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Score", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page
    .locator('tspan[data-slide-section="1"]', { hasText: "lower" })
    .first()
    .click();
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-system.abc-score-live")
        .first()
        .getAttribute("data-live-slide-section"),
    )
    .toBe("1");
  await expect(
    page.locator(".abc-score-slide-text").filter({ hasText: "lower" }),
  ).not.toHaveCount(0);
  await expect(
    page.locator(".abc-score-slide-text").filter({ hasText: "upper" }),
  ).toHaveCount(0);
});

test("requires an exact lyric verse when score notes are shared by multiple slides", async ({
  page,
  server,
}) => {
  await page.setViewportSize(desktopViewport);
  await authenticateAsAdmin(page, server);
  await startSession(
    page,
    server,
    "Verse score leader",
    server.localUrl,
    "verse-score.setlist.musicociel",
    "Verse Score",
  );
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Score", exact: true }).click();
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  const ambiguous = page.locator('[data-slide-candidates="0 1"]');
  await expect(ambiguous.first()).toBeVisible();
  await expect(ambiguous.first()).not.toHaveAttribute("data-slide-section");
  await expect(ambiguous.first()).not.toHaveAttribute("data-score-select");

  await expect
    .poll(async () =>
      page
        .locator(".abc-score-slide-text")
        .evaluateAll((items) => items.map((item) => item.textContent)),
    )
    .toContain("first");
  await expect(
    page.locator(".abc-score-slide-text").filter({ hasText: "second" }),
  ).toHaveCount(0);

  const endWords = page.locator(
    'text[data-name="unalignedWords"][data-slide-section="1"]',
  );
  await expect(endWords).toHaveCount(1);
  await endWords.click();
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-system.abc-score-live")
        .first()
        .getAttribute("data-live-slide-section"),
    )
    .toBe("1");

  await page
    .locator('tspan[data-slide-section="0"]', { hasText: "first" })
    .first()
    .click();
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-system.abc-score-live")
        .first()
        .getAttribute("data-live-slide-section"),
    )
    .toBe("0");

  await page
    .locator('tspan[data-slide-section="1"]', { hasText: "second" })
    .first()
    .click();
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-system.abc-score-live")
        .first()
        .getAttribute("data-live-slide-section"),
    )
    .toBe("1");
  await expect(
    page.locator(".abc-score-slide-text").filter({ hasText: "second" }),
  ).not.toHaveCount(0);
  await expect(endWords).toHaveClass(/abc-score-slide-text/u);
  await expect(
    page.locator(".abc-score-slide-text").filter({ hasText: "first" }),
  ).toHaveCount(0);
  const pagedScroll = await page
    .locator(".session-song .paged-view")
    .evaluate((element) => [element.scrollLeft, element.scrollTop]);
  expect(pagedScroll).toEqual([0, 0]);

  await page.keyboard.press("PageUp");
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-system.abc-score-live")
        .first()
        .getAttribute("data-live-slide-section"),
    )
    .toBe("0");
  await page.keyboard.press("PageDown");
  await expect
    .poll(async () =>
      page
        .locator(".abc-score-system.abc-score-live")
        .first()
        .getAttribute("data-live-slide-section"),
    )
    .toBe("1");
});

test("synchronizes score slides by explicit selection without broadcasting page browsing", async ({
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
  const expectScoreSection = async (target: Page, section: number) => {
    await expect
      .poll(async () =>
        target
          .locator(".abc-score-system.abc-score-live")
          .evaluateAll((systems) => [
            ...new Set(
              systems.map((system) =>
                system.getAttribute("data-live-slide-section"),
              ),
            ),
          ]),
      )
      .toEqual([String(section)]);
    const liveSystems = target.locator(".abc-score-system.abc-score-live");
    const paged = target.locator(".session-song .paged-view");
    await expect
      .poll(async () => {
        const currentPage = await paged.getAttribute("data-current-page");
        const livePages = await liveSystems.evaluateAll((systems) => [
          ...new Set(
            systems.map((system) => system.getAttribute("data-page-index")),
          ),
        ]);
        return currentPage !== null && livePages.includes(currentPage);
      })
      .toBe(true);
  };

  try {
    await leader.setViewportSize({ width: 700, height: 560 });
    await authenticateAsAdmin(leader, server);
    const room = await startSession(
      leader,
      server,
      "Score slide leader",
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

    const projector = await leader.context().newPage();
    await gotoApp(projector, appUrl(server.localUrl, "/projector", { room }));
    await expect(projector.locator(".projector-screen")).toContainText(
      "first",
      { timeout: 15_000 },
    );

    const scorePass = await createGuestPass(leader, {
      label: "Score slide follower",
      roles: ["follower"],
    });
    const scoreContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 520, height: 500 },
    });
    contexts.push(scoreContext);
    const scoreFollower = await joinSession(
      scoreContext,
      server,
      scorePass.secret,
      "Score slide follower",
      { currentSongText: "Systems In Motion" },
    );
    await selectScoreMode(scoreFollower);
    await expectScoreSection(scoreFollower, 0);

    const lyricsPass = await createGuestPass(leader, {
      label: "Lyrics follower",
      roles: ["follower"],
    });
    const lyricsContext = await browser.newContext({
      serviceWorkers: "allow",
      viewport: { width: 520, height: 500 },
    });
    contexts.push(lyricsContext);
    const lyricsFollower = await joinSession(
      lyricsContext,
      server,
      lyricsPass.secret,
      "Lyrics follower",
      { currentSongText: "Systems In Motion" },
    );
    await lyricsFollower
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    await lyricsFollower
      .getByRole("button", { name: "Lyrics + chords", exact: true })
      .click();
    await lyricsFollower
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    await expect(
      lyricsFollower.locator('.song-section[aria-current="true"]'),
    ).toContainText("first");

    const leaderPaged = leader.locator(".session-song .paged-view");
    await leader
      .getByRole("button", { name: "Next page", exact: true })
      .click();
    await expect(leaderPaged).not.toHaveAttribute("data-current-page", "0");
    await expect(projector.locator(".projector-screen")).toContainText("first");
    await expect(
      lyricsFollower.locator('.song-section[aria-current="true"]'),
    ).toContainText("first");

    await leader
      .locator('g[data-slide-section="1"] .abcjs-notehead')
      .first()
      .click();
    await expectScoreSection(leader, 1);
    await expectScoreSection(scoreFollower, 1);
    await expect(projector.locator(".projector-screen")).toContainText("third");
    await expect(projector.locator(".projector-screen")).not.toContainText(
      "first",
    );
    await expect(
      lyricsFollower.locator('.song-section[aria-current="true"]'),
    ).toContainText("third");

    const followerLivePages = (
      await scoreFollower
        .locator(".abc-score-system.abc-score-live")
        .evaluateAll((systems) => [
          ...new Set(
            systems.map((system) =>
              Number(system.getAttribute("data-page-index")),
            ),
          ),
        ])
    ).sort((left, right) => left - right);
    expect(followerLivePages.length).toBeGreaterThan(1);
    const followerPage = scoreFollower.locator(".session-song .paged-view");
    const followerCurrentPage = Number(
      await followerPage.getAttribute("data-current-page"),
    );
    const insidePage = followerLivePages.find(
      (livePage) => Math.abs(livePage - followerCurrentPage) === 1,
    );
    expect(insidePage).toBeDefined();
    await scoreFollower
      .getByRole("button", {
        name: insidePage! > followerCurrentPage ? "Next page" : "Previous page",
        exact: true,
      })
      .click();
    await expect(followerPage).toHaveAttribute(
      "data-current-page",
      String(insidePage),
    );
    await expect(
      scoreFollower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
    await expect(projector.locator(".projector-screen")).toContainText("third");

    await leader
      .getByRole("button", { name: "Display settings", exact: true })
      .click();
    await leader
      .getByRole("button", { name: "Lyrics + chords", exact: true })
      .click();
    await leader.keyboard.press("Home");
    await expect(leaderPaged).toHaveAttribute("data-current-page", "0");
    await leader
      .locator(".session-song .song-section")
      .filter({ hasText: "first" })
      .first()
      .click();
    await expect(projector.locator(".projector-screen")).toContainText("first");
    await expect(projector.locator(".projector-screen")).not.toContainText(
      "third",
    );
    await expectScoreSection(scoreFollower, 0);

    const followerPaged = scoreFollower.locator(".session-song .paged-view");
    const firstSlidePages = (
      await scoreFollower
        .locator(".abc-score-system.abc-score-live")
        .evaluateAll((systems) => [
          ...new Set(
            systems.map((system) =>
              Number(system.getAttribute("data-page-index")),
            ),
          ),
        ])
    ).sort((left, right) => left - right);
    const pageCount = Number(
      await followerPaged.getAttribute("data-page-count"),
    );
    expect(
      Array.from({ length: pageCount }, (_, index) => index).some(
        (index) => !firstSlidePages.includes(index),
      ),
    ).toBe(true);
    const browseDirection =
      firstSlidePages[0]! > 0 ? "Previous page" : "Next page";
    for (let step = 0; step < pageCount; step += 1) {
      const currentPage = Number(
        await followerPaged.getAttribute("data-current-page"),
      );
      if (!firstSlidePages.includes(currentPage)) break;
      await scoreFollower
        .getByRole("button", { name: browseDirection, exact: true })
        .click();
    }
    expect(
      firstSlidePages.includes(
        Number(await followerPaged.getAttribute("data-current-page")),
      ),
    ).toBe(false);
    await expect(
      scoreFollower.getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      }),
    ).toBeVisible();
    await expect(projector.locator(".projector-screen")).toContainText("first");
    await scoreFollower
      .getByRole("button", {
        name: "Not following — tap to follow",
        exact: true,
      })
      .click();
    await expect(
      scoreFollower.getByRole("button", { name: "Following", exact: true }),
    ).toBeVisible();
    await expectScoreSection(scoreFollower, 0);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
