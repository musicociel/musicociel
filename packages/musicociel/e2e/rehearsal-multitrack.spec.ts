import {
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  expectAppUrl,
} from "./helpers.js";
import { expect, test } from "./fixtures.js";

function createWavBuffer(durationSec: number, frequencyHz: number): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.max(1, Math.floor(sampleRate * durationSec));
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buffer.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate);
    buffer.writeInt16LE(Math.round(sample * 8000), 44 + i * 2);
  }
  return buffer;
}

test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
});

test.describe("local multitrack rehearsal", () => {
  test("imports tracks, mixes, loops, marks sections, and persists across reload", async ({
    page,
    server,
  }) => {
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
    );
    await expect(
      page.getByRole("heading", { name: "Amazing Grace", exact: true }),
    ).toBeVisible();

    await expect(page.locator("[data-rehearsal-bar]")).toHaveCount(0);

    await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
    await expect(page.locator("[data-rehearsal-bar]")).toBeVisible();

    await page
      .getByRole("link", { name: "Mixer & tracks", exact: true })
      .click();
    await expectAppUrl(page, /\/lib\/e2e\/daw\/amazing-grace\.cho$/);
    const drawer = page.locator("#rehearsal-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(
      "Tracks and markers are stored locally in this browser.",
    );

    const fileInput = drawer.locator('input[type="file"]');
    await fileInput.setInputFiles([
      {
        name: "guitar-guide.wav",
        mimeType: "audio/wav",
        buffer: createWavBuffer(2.0, 220),
      },
      {
        name: "vocal-harmony.wav",
        mimeType: "audio/wav",
        buffer: createWavBuffer(2.5, 440),
      },
    ]);

    const tracks = drawer.locator("[data-track-row]");
    await expect(tracks).toHaveCount(2);
    await expect(drawer.locator("[data-track-clip]")).toHaveCount(2);
    await expect(drawer.locator("[data-waveform-canvas]")).toHaveCount(2);
    await expect(drawer.locator("[data-daw-ruler]")).toBeVisible();

    const firstTrack = tracks.nth(0);
    const secondTrack = tracks.nth(1);
    await expect(firstTrack.getByLabel("Track name")).toHaveValue(
      "guitar-guide",
    );
    await expect(secondTrack.getByLabel("Track name")).toHaveValue(
      "vocal-harmony",
    );

    // Trim the start and end of the first track's clip using its edge handles
    const firstClip = firstTrack.locator("[data-track-clip]").first();
    const initialBox = await firstClip.boundingBox();
    expect(initialBox).not.toBeNull();

    const trimStartHandle = firstTrack
      .locator("[data-clip-trim-start]")
      .first();
    const startHandleBox = await trimStartHandle.boundingBox();
    expect(startHandleBox).not.toBeNull();
    await page.mouse.move(
      startHandleBox!.x + startHandleBox!.width / 2,
      startHandleBox!.y + startHandleBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      startHandleBox!.x + startHandleBox!.width / 2 + 24,
      startHandleBox!.y + startHandleBox!.height / 2,
      { steps: 4 },
    );
    await page.mouse.up();

    const trimEndHandle = firstTrack.locator("[data-clip-trim-end]").first();
    const endHandleBox = await trimEndHandle.boundingBox();
    expect(endHandleBox).not.toBeNull();
    await page.mouse.move(
      endHandleBox!.x + endHandleBox!.width / 2,
      endHandleBox!.y + endHandleBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      endHandleBox!.x + endHandleBox!.width / 2 - 24,
      endHandleBox!.y + endHandleBox!.height / 2,
      { steps: 4 },
    );
    await page.mouse.up();

    const trimmedBox = await firstClip.boundingBox();
    expect(trimmedBox).not.toBeNull();
    expect(trimmedBox!.width).toBeLessThan(initialBox!.width - 20);

    // Seek to 1.0s on the ruler and split the first track in the middle
    const ruler = drawer.locator("[data-daw-ruler]");
    const rulerBox = await ruler.boundingBox();
    expect(rulerBox).not.toBeNull();
    await page.mouse.click(
      rulerBox!.x + 80,
      rulerBox!.y + rulerBox!.height / 2,
    );
    await firstClip.click();
    await drawer
      .getByRole("button", { name: "Split at playhead", exact: true })
      .click();
    await expect(firstTrack.locator("[data-track-clip]")).toHaveCount(2);

    // Drag the second track's waveform clip horizontally to align it
    const secondClip = secondTrack.locator("[data-track-clip]");
    const clipBox = await secondClip.boundingBox();
    expect(clipBox).not.toBeNull();
    await page.mouse.move(
      clipBox!.x + clipBox!.width / 2,
      clipBox!.y + clipBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      clipBox!.x + clipBox!.width / 2 + 40,
      clipBox!.y + clipBox!.height / 2,
      { steps: 5 },
    );
    await page.mouse.up();
    await expect(secondTrack.locator("[data-track-offset]")).toHaveText(
      /^\+\d+ ms$/,
    );

    // Switch spatial playback mode to HRTF 3D
    await drawer.getByRole("button", { name: "HRTF 3D", exact: true }).click();
    await expect(
      drawer.getByRole("button", { name: "HRTF 3D", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    await firstTrack
      .getByRole("button", { name: "Mute guitar-guide", exact: true })
      .click();
    await expect(
      firstTrack.getByRole("button", {
        name: "Mute guitar-guide",
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");

    await secondTrack
      .getByRole("button", { name: "Solo vocal-harmony", exact: true })
      .click();
    await expect(
      secondTrack.getByRole("button", {
        name: "Solo vocal-harmony",
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");

    await drawer.getByRole("button", { name: /Section markers/i }).click();
    await drawer
      .getByRole("button", { name: "Set to current time" })
      .first()
      .click();

    await drawer
      .getByRole("link", { name: "Close Mixer & tracks", exact: true })
      .click();
    await expectAppUrl(page, /\/lib\/e2e\/song\/amazing-grace\.cho$/);
    await expect(drawer).toBeHidden();

    const bar = page.locator("[data-rehearsal-bar]");
    await bar.getByRole("button", { name: "Play", exact: true }).click();
    await expect(
      bar.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await bar.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(
      bar.getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();

    const timeline = bar.getByRole("slider", { name: "Seek playback" });
    await timeline.fill("0.5");
    await timeline.dispatchEvent("input");
    await bar.getByRole("button", { name: /Set loop start/i }).click();
    await timeline.fill("1.5");
    await timeline.dispatchEvent("input");
    await bar.getByRole("button", { name: /Set loop end/i }).click();
    await expect(
      bar.getByRole("button", { name: /Clear A–B loop/i }),
    ).toBeVisible();
    await bar.getByRole("button", { name: /Clear A–B loop/i }).click();
    await expect(
      bar.getByRole("button", { name: /Set loop start/i }),
    ).toBeVisible();

    await page.reload();
    await expect(page.locator("[data-rehearsal-bar]")).toBeVisible();
    await page
      .getByRole("link", { name: "Mixer & tracks", exact: true })
      .click();
    await expect(drawer.locator("[data-track-row]")).toHaveCount(2);
    await expect(
      drawer.locator("[data-track-row]").nth(0).locator("[data-track-clip]"),
    ).toHaveCount(2);
    await expect(
      drawer.getByRole("button", { name: "HRTF 3D", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      drawer.locator("[data-track-row]").nth(1).locator("[data-track-offset]"),
    ).toHaveText(/^\+\d+ ms$/);
    await expect(
      drawer
        .locator("[data-track-row]")
        .nth(0)
        .getByRole("button", { name: "Mute guitar-guide", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      drawer
        .locator("[data-track-row]")
        .nth(1)
        .getByRole("button", { name: "Solo vocal-harmony", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  test("continues the same playback across song, mixer, and other pages", async ({
    page,
    server,
  }) => {
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
    );
    await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
    await page
      .getByRole("link", { name: "Mixer & tracks", exact: true })
      .click();
    const drawer = page.locator("#rehearsal-drawer");
    await expect(drawer).toBeVisible();
    await drawer.locator('input[type="file"]').setInputFiles([
      {
        name: "continuous-playback.wav",
        mimeType: "audio/wav",
        buffer: createWavBuffer(8, 330),
      },
    ]);
    await expect(drawer.locator("[data-track-row]")).toHaveCount(1);

    await drawer.getByRole("button", { name: "Play", exact: true }).click();
    await expect(
      drawer.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();

    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
    );
    const bar = page.locator("[data-rehearsal-bar]");
    await expect(bar).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect(page.locator("[data-global-playback-miniplayer]")).toHaveCount(
      0,
    );

    await gotoApp(page, appUrl(server.localUrl, "/"));
    const miniplayer = page.locator("[data-global-playback-miniplayer]");
    await expect(miniplayer).toBeVisible();
    await expect(
      miniplayer.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    const seek = miniplayer.getByRole("slider", { name: "Seek playback" });
    await expect
      .poll(async () =>
        seek.evaluate((input: HTMLInputElement) => Number(input.value)),
      )
      .toBeGreaterThan(0);

    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/daw/amazing-grace.cho"),
    );
    await expect(
      drawer.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect(miniplayer).toHaveCount(0);
  });

  test("records a local take with native MediaRecorder directly into the track list", async ({
    page,
    server,
  }) => {
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/be-thou-my-vision.cho"),
    );
    await expect(
      page.getByRole("heading", { name: "Be Thou My Vision", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
    const bar = page.locator("[data-rehearsal-bar]");
    await expect(bar).toBeVisible();

    await bar.getByRole("button", { name: "Record", exact: true }).click();
    await expect(
      bar.getByRole("button", { name: "Stop", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(450);
    await bar.getByRole("button", { name: "Stop", exact: true }).click();

    await expect(
      bar.getByRole("button", { name: "Save track", exact: true }),
    ).toHaveCount(0);

    await page
      .getByRole("link", { name: "Mixer & tracks", exact: true })
      .click();
    const drawer = page.locator("#rehearsal-drawer");
    await expect(drawer.locator("[data-track-row]")).toHaveCount(1);
    await expect(
      drawer.locator("[data-track-row]").first().getByLabel("Track name"),
    ).toHaveValue("Track 1");

    await page.reload();
    await expectAppUrl(page, /\/lib\/e2e\/daw\/be-thou-my-vision\.cho$/);
    await expect(drawer).toBeVisible();
    await expect(drawer.locator("[data-track-row]")).toHaveCount(1);
  });

  test("fits cleanly on a 320px phone viewport without horizontal overflow", async ({
    page,
    server,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
    );
    await expect(
      page.getByRole("heading", { name: "Amazing Grace", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "More", exact: true }).click();
    await page
      .locator("#header-more-menu")
      .getByRole("button", { name: "Rehearsal", exact: true })
      .click();
    const bar = page.locator("[data-rehearsal-bar]");
    await expect(bar).toBeVisible();

    const barOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(barOverflow).toBe(false);

    await page
      .getByRole("link", { name: "Mixer & tracks", exact: true })
      .click();
    const drawer = page.locator("#rehearsal-drawer");
    await expect(drawer).toBeVisible();

    const drawerOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(drawerOverflow).toBe(false);
  });

  test("zoom fit and zoom out allow viewing a long full song without horizontal scroll", async ({
    page,
    server,
  }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await gotoApp(
      page,
      appUrl(server.localUrl, "/lib/e2e/daw/amazing-grace.cho"),
    );
    const drawer = page.locator("#rehearsal-drawer");
    await expect(drawer).toBeVisible();

    await drawer.locator('input[type="file"]').setInputFiles({
      name: "full-song.wav",
      mimeType: "audio/wav",
      buffer: createWavBuffer(180, 220),
    });
    await expect(drawer.locator("[data-track-clip]")).toHaveCount(1);

    await drawer.getByRole("button", { name: "Fit", exact: true }).click();

    const clipBox = await drawer
      .locator("[data-track-clip]")
      .first()
      .boundingBox();
    expect(clipBox).not.toBeNull();
    expect(clipBox!.x + clipBox!.width).toBeLessThanOrEqual(1024);
  });

  test("editor uploads multi-track audio to library and another viewer loads shared tracks", async ({
    browser,
    server,
  }) => {
    const editorContext = await browser.newContext();
    const editorPage = await editorContext.newPage();

    try {
      await authenticateAsAdmin(editorPage, server);
      await gotoApp(
        editorPage,
        appUrl(server.localUrl, "/lib/e2e/daw/amazing-grace.cho"),
      );
      const drawer = editorPage.locator("#rehearsal-drawer");
      await expect(drawer).toBeVisible();

      await drawer.locator('input[type="file"]').setInputFiles([
        {
          name: "piano-stem.wav",
          mimeType: "audio/wav",
          buffer: createWavBuffer(1.5, 261.63),
        },
        {
          name: "vocal-stem.wav",
          mimeType: "audio/wav",
          buffer: createWavBuffer(1.8, 329.63),
        },
      ]);

      await expect(drawer.locator("[data-track-row]")).toHaveCount(2);
      const saveButton = drawer.locator("[data-save-arrangement] button");
      await expect(saveButton).toBeEnabled();
      await saveButton.click();
      await expect(saveButton).toContainText("Saved");
      await expect(drawer.locator("[data-track-draft-badge]")).toHaveCount(0);
    } finally {
      await editorContext.close();
    }

    // Fresh browser context with empty IndexedDB verifies shared tracks load from the library
    const viewerContext = await browser.newContext();
    const viewerPage = await viewerContext.newPage();

    try {
      await gotoApp(
        viewerPage,
        appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
      );
      await expect(viewerPage.locator("[data-rehearsal-bar]")).toBeVisible();

      await viewerPage
        .getByRole("link", { name: "Mixer & tracks", exact: true })
        .click();
      const viewerDrawer = viewerPage.locator("#rehearsal-drawer");
      await expect(viewerDrawer.locator("[data-track-row]")).toHaveCount(2);
      await expect(
        viewerDrawer
          .locator("[data-track-row]")
          .nth(0)
          .getByLabel("Track name"),
      ).toHaveValue("piano-stem");
      await expect(
        viewerDrawer
          .locator("[data-track-row]")
          .nth(1)
          .getByLabel("Track name"),
      ).toHaveValue("vocal-stem");
    } finally {
      await viewerContext.close();
    }
  });
});
