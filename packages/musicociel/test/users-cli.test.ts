import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createAccountStore } from "@musicociel/auth/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitAdminStore } from "../src/server/admin-store.js";
import { runUsersCli } from "../src/server/users-cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("users CLI password setup", () => {
  it("allows adding an account without prompting for a password", async () => {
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

  it("reads a password from a file", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-users-cli-"));
    tempDirs.push(dataDir);
    const file = join(dataDir, "password");
    await writeFile(file, " from-a-file-123 ");
    const args = ["add", "file-user", "--password-file", file];
    expect(await runUsersCli(args, dataDir, { write: () => undefined })).toBe(
      0,
    );
    const accounts = await createAccountStore(join(dataDir, "auth"), {
      store: await createGitAdminStore(dataDir),
    });
    expect(
      await accounts.verifyLocalCredentials("file-user", " from-a-file-123 "),
    ).toBeTruthy();
  });

  it("reads a password from stdin exactly as received", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-users-cli-"));
    tempDirs.push(dataDir);
    const password = " from-stdin-123 \n";
    const stdin = vi
      .spyOn(process, "stdin", "get")
      .mockReturnValue(Readable.from([password]) as typeof process.stdin);
    try {
      const args = ["add", "stdin-user", "--password-stdin"];
      expect(await runUsersCli(args, dataDir, { write: () => undefined })).toBe(
        0,
      );
    } finally {
      stdin.mockRestore();
    }
    const accounts = await createAccountStore(join(dataDir, "auth"), {
      store: await createGitAdminStore(dataDir),
    });
    expect(
      await accounts.verifyLocalCredentials("stdin-user", password),
    ).toBeTruthy();
    expect(
      await accounts.verifyLocalCredentials("stdin-user", password.trim()),
    ).toBeFalsy();
  });

  it("does not repeat the value of an unknown option", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-users-cli-"));
    tempDirs.push(dataDir);
    const output: string[] = [];
    const write = (text: string) => output.push(text);
    const error = await runUsersCli(
      ["add", "x", "--password=hunter2"],
      dataDir,
      {
        write,
        error: write,
      },
    ).catch((cause: unknown) => cause);
    const shown = `${String(error)} ${output.join("")}`;
    expect(shown).toContain("--password");
    expect(shown).not.toContain("hunter2");
  });

  it("prints a one-time reset link without persisting the raw token", async () => {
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
      /^https:\/\/music\.example\.test\/base\/auth\/login\?reset=[A-Za-z0-9_-]{64}$/u,
    );
    const tokens = await readFile(
      join(dataDir, "auth", "user-tokens.json"),
      "utf8",
    );
    expect(tokens).not.toContain(output[0]!.split("=")[1]);
  });
});
