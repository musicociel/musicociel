import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccountStore } from "@musicociel/auth/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitAdminStore } from "../src/server/admin-store.js";
import { runUsersCli } from "../src/server/users-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("users CLI password setup", () => {
  it("allows adding an account without prompting for a password", async () => {
    vi.stubEnv("MUSICOCIEL_PASSWORD", "");
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-users-cli-"));
    tempDirs.push(dataDir);
    const output: string[] = [];
    const errors: string[] = [];

    expect(
      await runUsersCli(["add", "pending-user", "--data", dataDir], dataDir, {
        write: (line) => output.push(line),
        error: (line) => errors.push(line),
      }),
    ).toBe(0);
    expect(errors).toEqual([]);
    expect(output[0]).toContain("Created user");
    const adminStore = await createGitAdminStore(dataDir);
    const accounts = await createAccountStore(join(dataDir, "auth"), {
      store: adminStore,
    });
    const user = accounts.findUserByLocalUsername("pending-user");
    expect(user).toBeDefined();
    expect(accounts.hasLocalPassword(user!.id)).toBe(false);
  });

  it("prints a one-time reset link without persisting the raw token", async () => {
    vi.stubEnv("MUSICOCIEL_PASSWORD", "");
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-users-cli-"));
    tempDirs.push(dataDir);
    await writeFile(
      join(dataDir, "config.yml"),
      "publicUrl: https://music.example.test/base\n",
    );
    const output: string[] = [];
    expect(
      await runUsersCli(["add", "pending-user", "--data", dataDir], dataDir, {
        write: (line) => output.push(line),
      }),
    ).toBe(0);
    output.length = 0;

    expect(
      await runUsersCli(
        ["reset-link", "pending-user", "--data", dataDir],
        dataDir,
        { write: (line) => output.push(line) },
      ),
    ).toBe(0);
    expect(output[0]).toMatch(
      /^https:\/\/music\.example\.test\/base\/#\/login#reset=[A-Za-z0-9_-]{43}$/u,
    );
    const tokens = await readFile(
      join(dataDir, "auth", "user-tokens.json"),
      "utf8",
    );
    expect(tokens).not.toContain(output[0]!.split("=")[1]);
  });
});
