import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { builtinModules } from "node:module";
import { createServer } from "node:net";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryDirectory = resolve(packageDirectory, "../..");
const packageJson = JSON.parse(
  await readFile(join(packageDirectory, "package.json"), "utf8"),
);
const temporaryDirectory = await mkdtemp(
  join(tmpdir(), "musicociel-package-smoke-"),
);

async function filesBelow(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await filesBelow(path)));
    else files.push(path);
  }
  return files;
}

async function availablePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolveClose) => server.close(resolveClose));
  return address.port;
}

async function waitForResponse(url, process, output) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (process.exitCode !== null)
      throw new Error(`CLI exited early:\n${output()}`);
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
      continue;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
  }
  throw new Error(`CLI did not serve ${url}:\n${output()}`);
}

try {
  const packed = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--json", "--pack-destination", temporaryDirectory],
      { cwd: packageDirectory, encoding: "utf8" },
    ),
  )[0];
  assert.ok(packed?.filename);
  const tarball = join(temporaryDirectory, packed.filename);
  const packageFiles = packed.files.map(({ path }) => path);
  assert.ok(packageFiles.every((path) => !path.includes("node_modules/")));
  for (const schemaPath of [
    "lib/schemas/config.schema.json",
    "lib/schemas/publish-ui.schema.json",
    "lib/schemas/ui-config.schema.json",
  ])
    assert.ok(
      packageFiles.includes(schemaPath),
      `${schemaPath} missing from package`,
    );
  console.log(`musicociel tarball: ${packed.filename} (${packed.size} bytes)`);
  console.log(packageFiles.join("\n"));

  const unpackDirectory = join(temporaryDirectory, "unpacked");
  await mkdir(unpackDirectory);
  execFileSync("tar", ["-xzf", tarball, "-C", unpackDirectory]);
  const unpackedPackage = join(unpackDirectory, "package");
  const bundledFiles = await filesBelow(join(unpackedPackage, "lib"));
  const declarationFiles = await filesBelow(join(unpackedPackage, "dist"));
  const configSchema = JSON.parse(
    await readFile(
      join(unpackedPackage, "lib/schemas/config.schema.json"),
      "utf8",
    ),
  );
  assert.equal(configSchema.properties.ui.type, "object");
  assert.equal(
    configSchema.properties.ui.properties.features.properties.sessions.const,
    false,
  );
  assert.equal(configSchema.properties.smtp.properties.password, undefined);
  assert.equal(configSchema.additionalProperties, false);
  const jsFiles = bundledFiles.filter((path) => path.endsWith(".js"));
  const dtsFiles = declarationFiles.filter((path) => path.endsWith(".d.ts"));
  const importPattern =
    /\b(?:import|export)\s+(?:[^'"`]*?\s+from\s*)?["']([^"']+)["']|\bimport\(["']([^"']+)["']\)/gu;
  const builtins = new Set([
    ...builtinModules,
    ...builtinModules.map((module) => `node:${module}`),
  ]);
  const dependencies = new Set(Object.keys(packageJson.dependencies));

  for (const path of [...jsFiles, ...dtsFiles]) {
    const source = await readFile(path, "utf8");
    assert.doesNotMatch(
      source,
      /@musicociel\//u,
      `${path} has an internal import`,
    );
    if (!path.endsWith(".js")) continue;
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1] ?? match[2];
      if (!specifier || specifier.startsWith(".") || specifier.startsWith("/"))
        continue;
      assert.ok(
        builtins.has(specifier) ||
          [...dependencies].some(
            (dependency) =>
              specifier === dependency ||
              specifier.startsWith(`${dependency}/`),
          ),
        `${path} imports undeclared package ${specifier}`,
      );
    }
  }

  const consumerDirectory = join(temporaryDirectory, "consumer");
  await mkdir(consumerDirectory);
  execFileSync("npm", ["init", "--yes"], {
    cwd: consumerDirectory,
    stdio: "ignore",
  });
  execFileSync("npm", ["install", "--no-audit", "--no-fund", tarball], {
    cwd: consumerDirectory,
    stdio: "inherit",
  });
  execFileSync("npx", ["--no-install", "musicociel", "--help"], {
    cwd: consumerDirectory,
    stdio: "inherit",
  });
  for (const subpath of [
    "config.schema.json",
    "publish-ui.schema.json",
    "ui-config.schema.json",
  ])
    execFileSync(
      process.execPath,
      ["-e", `require.resolve("musicociel/schemas/${subpath}")`],
      { cwd: consumerDirectory, stdio: "inherit" },
    );

  const libraryDirectory = join(temporaryDirectory, "library");
  const dataDirectory = join(temporaryDirectory, "data");
  await mkdir(libraryDirectory);
  await writeFile(
    join(libraryDirectory, "smoke.cho"),
    "{title: Package smoke test}\n[C]Synthetic lyrics\n",
  );
  const port = await availablePort();
  const cliPath = join(
    consumerDirectory,
    "node_modules",
    "musicociel",
    "bin",
    "musicociel.js",
  );
  const child = spawn(
    process.execPath,
    [
      cliPath,
      "--data",
      dataDirectory,
      "--lib",
      `smoke=${libraryDirectory}`,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: consumerDirectory,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Musicociel package smoke",
        GIT_AUTHOR_EMAIL: "smoke@musicociel.invalid",
        GIT_COMMITTER_NAME: "Musicociel package smoke",
        GIT_COMMITTER_EMAIL: "smoke@musicociel.invalid",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const home = await waitForResponse(`${baseUrl}/`, child, () => output);
    assert.match(await home.text(), /<html/iu);
    const librariesResponse = await fetch(`${baseUrl}/api/libraries`);
    assert.equal(librariesResponse.status, 200);
    assert.equal(
      (await librariesResponse.json()).some(({ name }) => name === "smoke"),
      true,
    );
    const loginPage = await fetch(`${baseUrl}/auth/login`);
    assert.equal(loginPage.status, 200);
    assert.match(await loginPage.text(), /auth-ui\.js/u);
    for (const asset of ["auth-ui.js", "auth-ui.css"]) {
      const response = await fetch(`${baseUrl}/auth/assets/${asset}`);
      assert.equal(response.status, 200, `${asset} missing from package`);
      assert.ok((await response.text()).length > 1000);
    }
  } finally {
    child.kill("SIGTERM");
    await Promise.race([
      once(child, "exit"),
      new Promise((resolveDelay) => setTimeout(resolveDelay, 5_000)),
    ]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }

  await writeFile(
    join(consumerDirectory, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  await writeFile(
    join(consumerDirectory, "index.ts"),
    [
      'import { startServer as rootStart } from "musicociel";',
      'import { startServer } from "musicociel/server";',
      "void rootStart;",
      "void startServer;",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(consumerDirectory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        moduleResolution: "NodeNext",
        target: "ES2022",
        noEmit: true,
        strict: true,
        types: ["node"],
        typeRoots: [join(repositoryDirectory, "node_modules/@types")],
      },
      include: ["index.ts"],
    }),
  );
  execFileSync(
    process.execPath,
    [join(repositoryDirectory, "node_modules/typescript/bin/tsc"), "-p", "."],
    { cwd: consumerDirectory, stdio: "inherit" },
  );
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
