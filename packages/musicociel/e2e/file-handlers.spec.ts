import { expect, test } from "./fixtures.js";
import { gotoApp } from "./helpers.js";

test("dispatches launched ChordPro, OpenSong, and setlist files via window.launchQueue", async ({
  page,
  server,
}) => {
  await page.addInitScript(() => {
    const queue = {
      consumer: undefined as
        ((params: { files: unknown[] }) => void | Promise<void>) | undefined,
      pending: [] as Array<{ files: unknown[] }>,
      setConsumer(fn: (params: { files: unknown[] }) => void | Promise<void>) {
        this.consumer = fn;
        for (const item of this.pending.splice(0)) {
          void fn(item);
        }
      },
      push(files: unknown[]) {
        if (this.consumer) {
          void this.consumer({ files });
        } else {
          this.pending.push({ files });
        }
      },
    };
    Object.defineProperty(window, "launchQueue", {
      configurable: true,
      value: queue,
    });
    (
      globalThis as unknown as {
        __triggerLaunch: (name: string, content: string) => void;
      }
    ).__triggerLaunch = (name: string, content: string) => {
      const bytes = new TextEncoder().encode(content);
      const handle = {
        kind: "file",
        name,
        async getFile() {
          return {
            name,
            size: bytes.byteLength,
            lastModified: Date.now(),
            async arrayBuffer() {
              return bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength,
              );
            },
          };
        },
        async createWritable() {
          return {
            async write() {},
            async close() {},
          };
        },
      };
      queue.push([handle]);
    };
  });

  await gotoApp(page, server.localUrl);

  // 1. Launch a ChordPro file.
  await page.evaluate(() => {
    (
      globalThis as unknown as {
        __triggerLaunch: (name: string, content: string) => void;
      }
    ).__triggerLaunch(
      "launched-song.cho",
      "{title: Launched ChordPro}\n[G]Hello from OS\n",
    );
  });
  await expect(page).toHaveURL(
    /\/lib\/local(:|%3A)files\/song\/launched-song\.cho/u,
  );
  await expect(page.locator("body")).toContainText("Launched ChordPro");

  // 2. Launch an OpenSong file.
  await page.evaluate(() => {
    (
      globalThis as unknown as {
        __triggerLaunch: (name: string, content: string) => void;
      }
    ).__triggerLaunch(
      "launched-hymn.opensong",
      "<song><title>Launched OpenSong</title><lyrics>[V1]\n OpenSong line</lyrics></song>",
    );
  });
  await expect(page).toHaveURL(
    /\/lib\/local(:|%3A)files\/song\/launched-hymn\.opensong/u,
  );
  await expect(page.locator("body")).toContainText("Launched OpenSong");

  // 3. Launch a .musicociel setlist with an unresolved relative link.
  await page.evaluate(() => {
    (
      globalThis as unknown as {
        __triggerLaunch: (name: string, content: string) => void;
      }
    ).__triggerLaunch(
      "sunday.musicociel",
      "format: musicociel/1\ntype: setlist\ntitle: Launched Setlist\nentries:\n  - id: e1\n    extends: missing-song.cho\n",
    );
  });
  await expect(page).toHaveURL(
    /\/lib\/local(:|%3A)files\/setlist\/sunday\.musicociel/u,
  );
  await expect(
    page.getByRole("button", { name: "Open folder to load linked files" }),
  ).toBeVisible();
});
