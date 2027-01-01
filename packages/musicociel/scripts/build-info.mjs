import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function nonEmpty(value) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function gitCommit() {
  try {
    return nonEmpty(
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: packageDirectory,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return undefined;
  }
}

export function musicocielBuildInfo() {
  const packageJson = JSON.parse(
    readFileSync(resolve(packageDirectory, "package.json"), "utf8"),
  );
  return {
    version:
      nonEmpty(process.env.MUSICOCIEL_VERSION) ??
      packageJson.version ??
      "0.0.0",
    commit: nonEmpty(process.env.MUSICOCIEL_COMMIT) ?? gitCommit() ?? "",
  };
}

export function musicocielViteDefines() {
  const info = musicocielBuildInfo();
  return {
    __MUSICOCIEL_VERSION__: JSON.stringify(info.version),
    __MUSICOCIEL_COMMIT__: JSON.stringify(info.commit),
  };
}
