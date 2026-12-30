import {
  appUrl,
  authenticateAsAdmin,
  expectAppUrl,
  gotoApp,
} from "./helpers.js";
import { expect, test } from "./fixtures.js";

test.use({
  launchOptions: {
    args: ["--autoplay-policy=no-user-gesture-required"],
  },
});

async function waitForGeneratedScoreTrack(
  page: import("@playwright/test").Page,
) {
  const drawer = page.locator("#rehearsal-drawer");
  const scoreTrack = drawer
    .locator("[data-track-row]")
    .filter({ has: page.getByLabel("Track name") })
    .filter({ hasText: "Score" });
  await expect(scoreTrack).toHaveCount(1, { timeout: 20_000 });
  await expect(scoreTrack.getByText("Loading", { exact: true })).toHaveCount(
    0,
    { timeout: 20_000 },
  );
  await expect(
    scoreTrack.getByText("Something went wrong", { exact: true }),
  ).toHaveCount(0);
  return scoreTrack;
}

function scoreRenderCount(
  page: import("@playwright/test").Page,
): Promise<number> {
  return page.evaluate(
    () =>
      (window as Window & { __scoreRenderCount?: number }).__scoreRenderCount ??
      0,
  );
}

test("plays a generated ABC score track with score cursor and click-to-seek", async ({
  page,
  server,
}) => {
  await page.addInitScript(() => {
    interface RenderCountWindow extends Window {
      __scoreRenderCount?: number;
    }
    const countWindow = window as RenderCountWindow;
    countWindow.__scoreRenderCount = 0;
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (
      this: Worker,
      message: unknown,
      ...args: unknown[]
    ) {
      if ((message as { type?: unknown })?.type === "render") {
        countWindow.__scoreRenderCount =
          (countWindow.__scoreRenderCount ?? 0) + 1;
      }
      return postMessage.call(this, message, ...(args as never[]));
    } as typeof Worker.prototype.postMessage;
  });
  await gotoApp(page, appUrl(server.url, "/lib/e2e/song/multi-tune.abc"));
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
  const bar = page.locator("[data-rehearsal-bar]");
  await expect(bar).toBeVisible();
  const seek = bar.getByRole("slider", { name: "Seek playback" });
  await expect(seek).toBeEnabled({ timeout: 20_000 });
  const duration = Number(await seek.getAttribute("max"));
  expect(duration).toBeGreaterThan(5);

  await page
    .getByRole("button", { name: "Mixer & tracks", exact: true })
    .click();
  await expectAppUrl(page, /\/lib\/e2e\/daw\/multi-tune\.abc$/u);
  const scoreTrack = await waitForGeneratedScoreTrack(page);
  await expect(scoreTrack.getByLabel("Track name")).toHaveValue("Score");
  await expect(scoreTrack.locator("[data-waveform-canvas]")).toHaveCount(1);
  await expect(scoreTrack.locator("[data-clip-trim-start]")).toHaveCount(0);
  await expect(scoreTrack.locator("[data-clip-trim-end]")).toHaveCount(0);
  await scoreTrack.getByRole("button", { name: "Track options" }).click();
  await expect(
    scoreTrack.getByRole("button", { name: "Export track" }),
  ).toHaveCount(0);
  await expect(
    scoreTrack.getByRole("button", { name: /Delete track/i }),
  ).toHaveCount(0);
  await expect(
    scoreTrack.getByRole("link", { name: "GeneralUser GS" }),
  ).toBeVisible();
  await expect(
    scoreTrack.getByRole("link", { name: "spessasynth_core" }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Close Mixer & tracks", exact: true })
    .click();
  await expectAppUrl(page, /\/lib\/e2e\/song\/multi-tune\.abc$/u);
  await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
  await expect(seek).toBeEnabled({ timeout: 20_000 });

  await seek.evaluate((input: HTMLInputElement) => {
    input.value = "2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect
    .poll(async () => Number(await seek.inputValue()))
    .toBeCloseTo(2, 1);

  const rendersBeforeTranspose = await scoreRenderCount(page);
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await page.locator('select[aria-label="Key"]').selectOption("2");
  await page
    .getByRole("button", { name: "Display settings", exact: true })
    .click();
  await expect
    .poll(() => scoreRenderCount(page))
    .toBeGreaterThan(rendersBeforeTranspose);
  await expect(seek).toBeEnabled({ timeout: 20_000 });
  await expect
    .poll(async () => Number(await seek.inputValue()))
    .toBeGreaterThan(1.5);

  await bar.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator('[data-live-score-position="true"]')).toBeVisible({
    timeout: 5_000,
  });
  await bar.getByRole("button", { name: "Pause", exact: true }).click();

  const systems = page.locator(".abc-score-system");
  const systemCount = await systems.count();
  expect(systemCount).toBeGreaterThan(1);
  const target = systems.nth(systemCount - 1);
  const targetStart = Number(await target.getAttribute("data-score-start"));
  expect(targetStart).toBeGreaterThan(0);
  await target.click();
  await expect
    .poll(async () => Number(await seek.inputValue()))
    .toBeGreaterThan(2);
});

test("follows generated score playback across paginated tunes", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await gotoApp(page, appUrl(server.url, "/lib/e2e/song/playback-pages.abc"));
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();

  await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
  const bar = page.locator("[data-rehearsal-bar]");
  const seek = bar.getByRole("slider", { name: "Seek playback" });
  await expect(seek).toBeEnabled({ timeout: 20_000 });
  const paged = page.locator(".paged-view");
  await expect(paged).toHaveAttribute("data-page-count", /^[2-9]\d*$/u);

  await bar.getByRole("button", { name: "Play", exact: true }).click();
  await expect
    .poll(async () => Number(await paged.getAttribute("data-current-page")), {
      timeout: 5_000,
    })
    .toBeGreaterThan(0);
  await expect(page.locator('[data-live-score-position="true"]')).toBeVisible();
  await bar.getByRole("button", { name: "Pause", exact: true }).click();
});

test("adds generated score tracks for NWCTXT and embedded ABC songs", async ({
  page,
  server,
}) => {
  for (const path of ["score-song.nwctxt", "abc-mixed.cho"]) {
    await gotoApp(page, appUrl(server.localUrl, `/lib/e2e/daw/${path}`));
    const scoreTrack = await waitForGeneratedScoreTrack(page);
    await expect(scoreTrack.getByLabel("Track name")).toHaveValue("Score");
    await expect(scoreTrack.locator("[data-waveform-canvas]")).toHaveCount(1);
  }
});

test("shows a generated score error for unplayable ABC", async ({
  page,
  server,
}) => {
  await gotoApp(page, appUrl(server.url, "/lib/e2e/daw/rest-only.abc"));
  const drawer = page.locator("#rehearsal-drawer");
  const scoreTrack = drawer
    .locator("[data-track-row]")
    .filter({ hasText: "Score" });
  await expect(scoreTrack).toHaveCount(1, { timeout: 20_000 });
  await expect(
    scoreTrack.getByText("Could not generate the score audio", {
      exact: true,
    }),
  ).toBeVisible({ timeout: 20_000 });
});

async function readGeneratedDraftMix(
  page: import("@playwright/test").Page,
): Promise<{ gain?: number; mute?: boolean } | undefined> {
  return page.evaluate(async () => {
    const databases = (await indexedDB.databases?.()) ?? [];
    if (!databases.some((item) => item.name === "musicociel-local-tracks"))
      return undefined;
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("musicociel-local-tracks", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      if (!database.objectStoreNames.contains("songs")) return undefined;
      const transaction = database.transaction("songs", "readonly");
      const song = await new Promise<
        | { generatedTracks?: Array<{ gain?: number; mute?: boolean }> }
        | undefined
      >((resolve, reject) => {
        const request = transaction
          .objectStore("songs")
          .get("e2e\0multi-tune.abc");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return song?.generatedTracks?.[0];
    } finally {
      database.close();
    }
  });
}

test("keeps generated score playback controls usable on a phone", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoApp(page, appUrl(server.url, "/lib/e2e/song/multi-tune.abc"));
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
  const bar = page.locator("[data-rehearsal-bar]");
  await expect(
    bar.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    bar.getByRole("slider", { name: "Seek playback" }),
  ).toBeEnabled();
  await expect(
    bar.getByRole("button", { name: "Mixer & tracks" }),
  ).toBeVisible();
  await bar.getByRole("button", { name: "Mixer & tracks" }).click();
  await waitForGeneratedScoreTrack(page);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
});

test("persists generated score mixer settings in the shared arrangement", async ({
  browser,
  server,
}) => {
  const editorContext = await browser.newContext();
  const editorPage = await editorContext.newPage();
  try {
    await authenticateAsAdmin(editorPage, server);
    await gotoApp(
      editorPage,
      appUrl(server.localUrl, "/lib/e2e/daw/multi-tune.abc"),
    );
    const scoreTrack = await waitForGeneratedScoreTrack(editorPage);
    await scoreTrack.getByRole("button", { name: "Mute Score" }).click();
    await scoreTrack.getByRole("button", { name: "Solo Score" }).click();
    const volume = scoreTrack.getByLabel("Volume Score");
    await volume.evaluate((input: HTMLInputElement) => {
      input.value = "0.5";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect
      .poll(async () => {
        const mix = await readGeneratedDraftMix(editorPage);
        return [mix?.gain, mix?.mute];
      })
      .toEqual([0.5, true]);
    await editorPage.reload();
    const reloadedScoreTrack = await waitForGeneratedScoreTrack(editorPage);
    await expect(reloadedScoreTrack.getByLabel("Volume Score")).toHaveValue(
      "0.5",
    );
    await expect(
      reloadedScoreTrack.getByRole("button", { name: "Mute Score" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reloadedScoreTrack.getByRole("button", { name: "Solo Score" }),
    ).toHaveAttribute("aria-pressed", "true");
    const saveButton = editorPage.locator("[data-save-arrangement] button");
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(saveButton).toContainText("Saved", { timeout: 10_000 });
  } finally {
    await editorContext.close();
  }

  const viewerContext = await browser.newContext();
  const viewerPage = await viewerContext.newPage();
  try {
    await server.authenticateContext(viewerContext);
    await gotoApp(
      viewerPage,
      appUrl(server.localUrl, "/lib/e2e/daw/multi-tune.abc"),
    );
    const scoreTrack = await waitForGeneratedScoreTrack(viewerPage);
    await expect(scoreTrack.getByLabel("Volume Score")).toHaveValue("0.5");
    await expect(
      scoreTrack.getByRole("button", { name: "Mute Score" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      scoreTrack.getByRole("button", { name: "Solo Score" }),
    ).toHaveAttribute("aria-pressed", "true");
  } finally {
    await viewerContext.close();
  }
});
