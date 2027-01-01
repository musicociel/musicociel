import { appUrl, expectAppUrl, gotoApp } from "./helpers.js";
import { expect, test } from "./fixtures.js";

test.use({
  launchOptions: {
    args: ["--autoplay-policy=no-user-gesture-required"],
  },
});

test("shares generated playback across song, mixer, and playlist contexts", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/playlist-one.abc"),
  );
  await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
  const bar = page.locator("[data-rehearsal-bar]");
  await expect(bar).toBeVisible();
  const play = bar.getByRole("button", { name: "Play", exact: true });
  await expect(play).toBeEnabled({ timeout: 20_000 });
  await play.click();
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();

  await gotoApp(page, appUrl(server.localUrl, "/"));
  const miniplayer = page.locator("[data-global-playback-miniplayer]");
  await expect(miniplayer).toBeVisible();
  await expect(
    miniplayer.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();

  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e/daw/playlist-one.abc"));
  const drawer = page.locator("#rehearsal-drawer");
  await expect(
    drawer.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await expect(miniplayer).toHaveCount(0);

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/playlist-two.abc"),
  );
  await page.getByRole("button", { name: "Rehearsal", exact: true }).click();
  const replacePlay = bar.getByRole("button", { name: "Play", exact: true });
  await expect(replacePlay).toBeEnabled();
  await replacePlay.click();
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible({ timeout: 20_000 });

  await gotoApp(page, appUrl(server.localUrl, "/"));
  await miniplayer
    .getByRole("button", { name: "Stop playback", exact: true })
    .click();
  await expect(miniplayer).toHaveCount(0);

  await gotoApp(
    page,
    appUrl(
      server.localUrl,
      "/lib/e2e/setlist/playback-plan.setlist.musicociel",
    ),
  );
  await page
    .getByRole("button", { name: "Play playlist", exact: true })
    .click();
  await expect(miniplayer).toBeVisible();
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist One", {
    timeout: 20_000,
  });

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/playlist-one.abc"),
  );
  await expect(bar).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await expect(miniplayer).toHaveCount(0);
  await expect(
    bar.getByRole("button", { name: "Next song", exact: true }),
  ).toBeVisible();

  await bar.getByRole("button", { name: "Next song", exact: true }).click();
  await expect(miniplayer).toBeVisible();
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist Two", {
    timeout: 20_000,
  });
  await expect(miniplayer.getByText("3/3")).toBeVisible();
});

test("loops back to the first song when playlist playback ends", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(
      server.localUrl,
      "/lib/e2e/setlist/playback-plan.setlist.musicociel",
    ),
  );
  await page
    .getByRole("button", { name: "Play playlist", exact: true })
    .click();
  const miniplayer = page.locator("[data-global-playback-miniplayer]");
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist One", {
    timeout: 20_000,
  });
  const repeat = miniplayer.getByRole("button", {
    name: "Repeat playlist",
    exact: true,
  });
  await expect(repeat).toHaveAttribute("aria-pressed", "false");
  await repeat.click();
  await expect(repeat).toHaveAttribute("aria-pressed", "true");

  await miniplayer
    .getByRole("button", { name: "Next song", exact: true })
    .click();
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist Two", {
    timeout: 20_000,
  });
  await expect(miniplayer.getByText("3/3")).toBeVisible();
  const seek = miniplayer.getByRole("slider", { name: "Seek playback" });
  await expect(seek).toBeEnabled({ timeout: 20_000 });
  await seek.evaluate((element) => {
    const input = element as HTMLInputElement;
    input.value = String(Math.max(0, Number(input.max) - 0.2));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await expect(miniplayer.getByRole("link")).toHaveText("Playlist One", {
    timeout: 20_000,
  });
  await expect(miniplayer.getByText("1/3")).toBeVisible();
  await expect(
    miniplayer.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
});

test("plays a setlist continuously with navigation, following, and voice controls", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(
      server.localUrl,
      "/lib/e2e/setlist/playback-plan.setlist.musicociel",
    ),
  );
  await expect(
    page.getByRole("heading", { name: "Playback playlist" }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Play playlist", exact: true })
    .click();
  const miniplayer = page.locator("[data-global-playback-miniplayer]");
  await expect(miniplayer).toBeVisible();
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist One");
  await expect(miniplayer.getByText("1/3")).toBeVisible();
  const seek = miniplayer.getByRole("slider", { name: "Seek playback" });
  await expect(seek).toBeEnabled({ timeout: 20_000 });

  await expect
    .poll(async () => Number(await seek.inputValue()), { timeout: 5_000 })
    .toBeGreaterThan(0.1);
  const beforeNavigation = Number(await seek.inputValue());
  await page.getByRole("link", { name: "Musicociel" }).first().click();
  await expectAppUrl(page, /\/$/u);
  await expect(miniplayer).toBeVisible();
  await expect
    .poll(async () => Number(await seek.inputValue()), { timeout: 5_000 })
    .toBeGreaterThan(beforeNavigation);

  await miniplayer.getByRole("link").click();
  await expectAppUrl(page, /setlist\/playback-plan\.setlist\.musicociel/u);
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
  await expect(page.locator('[data-live-score-position="true"]')).toBeVisible({
    timeout: 8_000,
  });

  await miniplayer.getByRole("button", { name: "Pause", exact: true }).click();
  await page
    .locator("main footer")
    .getByRole("button", { name: "Next song", exact: true })
    .click();
  await expect(page).toHaveURL(/song=invalid/u);
  await expect(page).not.toHaveURL(/follow=1/u);
  await page
    .locator("main footer")
    .getByRole("button", { name: "Next song", exact: true })
    .click();
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
  await expect(page).toHaveURL(/song=second/u);
  await expect(page).not.toHaveURL(/follow=1/u);
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist One");

  await page
    .locator("main footer")
    .getByRole("button", { name: "Back to list", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Playback playlist" }),
  ).toBeVisible();
  await expect(page).not.toHaveURL(/song=/u);
  await expect(page).not.toHaveURL(/follow=1/u);
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist One");

  await miniplayer.getByRole("link").click();
  await expect(page).toHaveURL(/song=first&follow=1/u);
  await miniplayer.getByRole("button", { name: "Play", exact: true }).click();

  await seek.evaluate((element) => {
    const input = element as HTMLInputElement;
    input.value = String(Math.max(0, Number(input.max) - 0.2));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist Two", {
    timeout: 15_000,
  });
  await expect(miniplayer.getByText("3/3")).toBeVisible();
  await expect(page).toHaveURL(/song=second/u);
  await expect(page.locator('[data-live-score-position="true"]')).toBeVisible({
    timeout: 8_000,
  });
  await expect(
    miniplayer.getByText("Skipped unavailable songs: 1"),
  ).toBeVisible();

  await seek.evaluate((element) => {
    const input = element as HTMLInputElement;
    input.value = "0";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await miniplayer
    .getByRole("button", { name: "Previous song", exact: true })
    .click();
  await expect(miniplayer.getByRole("link")).toHaveText("Playlist One", {
    timeout: 15_000,
  });
  await expect(miniplayer.getByText("1/3")).toBeVisible();
  await expect(
    miniplayer.getByText("Skipped unavailable songs: 1"),
  ).toBeVisible();

  await miniplayer
    .getByRole("button", { name: "Playlist voices", exact: true })
    .click();
  const drawer = page.locator("[data-playlist-voice-settings]");
  await expect(drawer).toBeVisible();
  await expect(drawer.locator("[data-playlist-voice-row='Tenor']")).toBeVisible(
    {
      timeout: 10_000,
    },
  );
  await expect(
    drawer.locator("[data-playlist-voice-row='Accompaniment']"),
  ).toBeVisible();
  await drawer
    .locator("[data-playlist-voice-row='Tenor'] button")
    .first()
    .click();
  await drawer
    .getByRole("button", { name: "Without my voice", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem(
          "musicociel.playlistVoices.e2e\0playback-plan.setlist.musicociel",
        ),
      ),
    )
    .toContain('"mode":"others"');

  expect(
    await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open("musicociel-score-audio", 1);
          request.onsuccess = () => {
            const database = request.result;
            const count = database
              .transaction("voices")
              .objectStore("voices")
              .count();
            count.onsuccess = () => {
              database.close();
              resolve(count.result);
            };
            count.onerror = () => reject(count.error);
          };
          request.onerror = () => reject(request.error);
        }),
    ),
  ).toBeGreaterThan(0);

  await page.setViewportSize({ width: 390, height: 760 });
  await expect(miniplayer).toBeVisible();
  await expect(drawer).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  await miniplayer.getByRole("button", { name: "Stop playback" }).click();
  await expect(miniplayer).toHaveCount(0);

  await page.goto(
    appUrl(
      server.localUrl,
      "/lib/e2e/setlist/playback-plan.setlist.musicociel",
      {
        song: "second",
      },
    ),
  );
  await expect(
    page.getByRole("heading", { name: "Playlist Two" }),
  ).toBeVisible();
  await expect(
    page.locator('[data-abc-score][data-abc-rendered="true"]'),
  ).toBeVisible();
});
