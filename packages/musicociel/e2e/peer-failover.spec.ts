import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createAccountStore, createAuth } from "@musicociel/auth/server";
import { createMusicocielAuthPolicy } from "../dist/protocol/rights.js";
import { createGitAdminStore } from "../dist/server/admin-store.js";
import { startServer } from "../dist/server/start.js";

async function startFailoverProxy(initialPort: number): Promise<{
  url: string;
  setTargetPort: (port: number) => void;
  close: () => Promise<void>;
}> {
  let targetPort = initialPort;
  const proxy = createServer((req, res) => {
    const upstream = httpRequest(
      {
        hostname: "127.0.0.1",
        port: targetPort,
        method: req.method,
        path: req.url,
        headers: req.headers,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upstream.on("error", (err) => {
      res.writeHead(502);
      res.end(err.message);
    });
    req.pipe(upstream);
  });

  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    setTargetPort(nextPort: number) {
      targetPort = nextPort;
    },
    close() {
      return new Promise<void>((resolve, reject) =>
        proxy.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}

test("transparent single-URL failover between primary and local peer preserves login and syncs edits", async ({
  page,
}) => {
  const cookieSecret = "0123456789abcdef".repeat(4);
  const peerToken = "e2e-failover-peer-token-0123456789";
  const previousCookieSecret = process.env.MUSICOCIEL_COOKIE_SECRET;
  process.env.MUSICOCIEL_COOKIE_SECRET = cookieSecret;

  const rootDir = await mkdtemp(join(tmpdir(), "musicociel-e2e-failover-"));
  const primaryDir = join(rootDir, "primary");
  const localDir = join(rootDir, "local");

  let primary: Awaited<ReturnType<typeof startServer>> | undefined;
  let local: Awaited<ReturnType<typeof startServer>> | undefined;
  let proxy: Awaited<ReturnType<typeof startFailoverProxy>> | undefined;

  try {
    const primaryAdminStore = await createGitAdminStore(primaryDir);
    const primaryAccounts = await createAccountStore(join(primaryDir, "auth"), {
      store: primaryAdminStore,
    });
    const admin = await primaryAccounts.createUser({
      username: "leader",
      password: "Password123!",
      name: "Leader",
    });
    const primaryAuth = await createAuth({
      dataDir: primaryDir,
      store: primaryAdminStore,
      policy: createMusicocielAuthPolicy(),
    });
    await primaryAuth.grantSystem(`user:${admin.id}`, "server", ["admin"]);
    await primaryAuth.flush();

    primary = await startServer({
      dataDir: primaryDir,
      host: "127.0.0.1",
      port: 0,
      peer: { role: "primary", id: "vps", token: peerToken },
    });
    const primaryUrl = `http://127.0.0.1:${primary.port}`;

    // Bootstrap private library and song on primary.
    const loginRes = await fetch(`${primaryUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "leader",
        password: "Password123!",
      }),
    });
    expect(loginRes.status).toBe(200);
    const adminCookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;
    await fetch(`${primaryUrl}/api/libraries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({ name: "songs", public: false }),
    });
    await fetch(`${primaryUrl}/api/libraries/songs/files/grace.cho`, {
      method: "PUT",
      headers: { "Content-Type": "text/plain", Cookie: adminCookie },
      body: "{title: Amazing Grace}\n\n[G]Amazing grace how sweet the sound\n",
    });

    local = await startServer({
      dataDir: localDir,
      host: "127.0.0.1",
      port: 0,
      peer: {
        role: "local",
        id: "venue-booth",
        primaryUrl,
        token: peerToken,
        syncIntervalSec: 3600,
      },
    });
    await local.syncPeerNow?.();

    proxy = await startFailoverProxy(primary.port);

    // 1. Authenticate in the browser at the single public URL (routed to primary).
    await page.goto(proxy.url);
    const loginStatus = await page.evaluate(async () => {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "leader",
          password: "Password123!",
        }),
      });
      return res.status;
    });
    expect(loginStatus).toBe(200);

    await page.goto(`${proxy.url}/lib/songs/song/grace.cho`);
    await expect(
      page.getByText("Amazing grace how sweet the sound"),
    ).toBeVisible({ timeout: 15_000 });

    // 2. Flip the single URL from primary to local (simulating WAN outage / LAN takeover).
    proxy.setTargetPort(local.port);
    await page.reload();
    await expect(
      page.getByText("Amazing grace how sweet the sound"),
    ).toBeVisible({ timeout: 15_000 });

    // Verify browser is still authenticated on local without re-logging in, and edit the song.
    const editStatus = await page.evaluate(async () => {
      const put = await fetch("/api/libraries/songs/files/grace.cho", {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "{title: Amazing Grace}\n\n[G]Saved a wretch like me\n",
      });
      return put.status;
    });
    expect(editStatus).toBe(200);

    // 3. Sync local back to primary, then flip the single URL back to primary.
    await local.syncPeerNow?.();
    proxy.setTargetPort(primary.port);
    await page.reload();
    await expect(page.getByText("Saved a wretch like me")).toBeVisible({
      timeout: 15_000,
    });
  } finally {
    await proxy?.close();
    await local?.close();
    await primary?.close();
    if (previousCookieSecret === undefined) {
      delete process.env.MUSICOCIEL_COOKIE_SECRET;
    } else {
      process.env.MUSICOCIEL_COOKIE_SECRET = previousCookieSecret;
    }
    await rm(rootDir, { recursive: true, force: true });
  }
});
