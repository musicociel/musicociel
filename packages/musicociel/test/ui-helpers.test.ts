import { expect, it } from "vitest";
import { formatSongKey } from "../src/client/lib/chord-style.js";
import { newSessionLink } from "../src/client/lib/session-links.js";

it("formatSongKey applies the chord name style", () => {
  expect(formatSongKey("Am", "latin")).toBe("Lam");
  expect(formatSongKey("Am", "source")).toBe("Am");
  expect(formatSongKey("?", "latin")).toBe("?");
});

it("newSessionLink carries the setlist and a trimmed name", () => {
  expect(newSessionLink("https://x.test/", { local: false })).toBe(
    "https://x.test/#/session/new",
  );
  expect(
    newSessionLink("https://x.test", {
      local: true,
      library: "lib",
      setlist: "a.setlist.musicociel",
      title: "  Sunday  ",
    }),
  ).toBe(
    "https://x.test/#/session/local:new#library=lib&setlist=a.setlist.musicociel&title=Sunday",
  );
});
