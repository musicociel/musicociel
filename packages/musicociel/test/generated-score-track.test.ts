import { MultitrackEngine } from "@musicociel/multitrack";
import { describe, expect, it } from "vitest";
import {
  generatedScoreTrackId,
  installGeneratedScoreTrack,
} from "../src/client/lib/generated-score-track.js";

describe("generated score track installation", () => {
  it("keeps preparation failures visible on the generated mixer track", async () => {
    const engine = new MultitrackEngine();
    await expect(
      installGeneratedScoreTrack(engine, 'X:1\nM:4/4\nL:1/4\nK:C\n"C"z4|]', 0),
    ).rejects.toThrow("no playable notes");
    const track = engine
      .getState()
      .tracks.find((item) => item.id === generatedScoreTrackId(0));
    expect(track?.loaded).toBe(false);
    expect(track?.error).toContain("no playable notes");
  });
});
