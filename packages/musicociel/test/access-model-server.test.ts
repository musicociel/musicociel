import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startServer, type RunningServer } from "../src/server/start.js";

const servers: RunningServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mc-access-srv-"));
  dirs.push(dir);
  return dir;
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Expected Set-Cookie header");
  return raw.split(";")[0]!;
}

describe("musicociel server access model & Display Groups", () => {
  it("enforces local-password rights for login and password changes", async () => {
    const dataDir = await makeTempDir();
    const running = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    servers.push(running);
    const base = `http://127.0.0.1:${running.port}`;
    const bootstrapSecret = (await running.getBootstrapUrl())
      ? (new URL((await running.getBootstrapUrl())!).searchParams.get("i") ??
        undefined)
      : undefined;
    const signupRes = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "auth-rights-admin",
        password: "admin-password-123",
        inviteSecret: bootstrapSecret,
      }),
    });
    expect(signupRes.status).toBe(201);
    const adminCookie = cookieFrom(signupRes);

    const createUser = await fetch(`${base}/api/auth/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        username: "local-user",
        password: "user-password-123",
      }),
    });
    expect(createUser.status).toBe(201);
    const created = (await createUser.json()) as {
      id: string;
      canUseLocalPassword: boolean;
      grants: Array<{ scope: string; roles: string[]; level: string }>;
    };
    expect(created.canUseLocalPassword).toBe(true);
    expect(
      created.grants.find((grant) => grant.scope === "auth"),
    ).toBeUndefined();

    const login = (username = "local-user", password = "user-password-123") =>
      fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
    const expectGenericLoginFailure = async (response: Response) => {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "invalid_credentials" });
    };
    const initialLogin = await login();
    expect(initialLogin.status).toBe(200);
    const userCookie = cookieFrom(initialLogin);

    const revoke = await fetch(`${base}/api/auth/locks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        subject: `user:${created.id}`,
        scope: "auth",
        role: "localPassword",
      }),
    });
    expect(revoke.status).toBe(201);
    const revokeLock = (await revoke.json()) as { lock: { id: string } };
    const lockedUser = await fetch(
      `${base}/api/auth/users/${encodeURIComponent(created.id)}`,
      { headers: { Cookie: adminCookie } },
    );
    expect(lockedUser.status).toBe(200);
    expect(
      ((await lockedUser.json()) as { canUseLocalPassword: boolean })
        .canUseLocalPassword,
    ).toBe(false);
    await expectGenericLoginFailure(await login());
    await expectGenericLoginFailure(
      await login("local-user", "wrong-password-123"),
    );
    await expectGenericLoginFailure(
      await login("missing-user", "user-password-123"),
    );
    const change = await fetch(`${base}/api/auth/me/local`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: userCookie },
      body: JSON.stringify({
        username: "local-user",
        password: "new-password-123",
      }),
    });
    expect(change.status).toBe(403);
    expect(await change.json()).toEqual({
      error: "local_password_not_allowed",
    });

    const restore = await fetch(
      `${base}/api/auth/locks/${encodeURIComponent(revokeLock.lock.id)}`,
      { method: "DELETE", headers: { Cookie: adminCookie } },
    );
    expect(restore.status).toBe(204);
    const restoredUser = await fetch(
      `${base}/api/auth/users/${encodeURIComponent(created.id)}`,
      { headers: { Cookie: adminCookie } },
    );
    expect(restoredUser.status).toBe(200);
    expect(
      ((await restoredUser.json()) as { canUseLocalPassword: boolean })
        .canUseLocalPassword,
    ).toBe(true);
    expect((await login()).status).toBe(200);

    const disable = await fetch(
      `${base}/api/auth/users/${encodeURIComponent(created.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ disabled: true }),
      },
    );
    expect(disable.status).toBe(200);
    await expectGenericLoginFailure(await login());
  });

  it("uses effective anonymous rights for public local-password signup", async () => {
    const dataDir = await makeTempDir();
    const running = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    servers.push(running);
    const base = `http://127.0.0.1:${running.port}`;
    const bootstrapUrl = await running.getBootstrapUrl();
    const bootstrapSecret = bootstrapUrl
      ? (new URL(bootstrapUrl).searchParams.get("i") ?? undefined)
      : undefined;
    const bootstrap = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "public-signup-admin",
        password: "admin-password-123",
        inviteSecret: bootstrapSecret,
      }),
    });
    expect(bootstrap.status).toBe(201);
    const adminCookie = cookieFrom(bootstrap);
    const headers = { "Content-Type": "application/json", Cookie: adminCookie };

    const signup = (username: string) =>
      fetch(`${base}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: "public-password-123" }),
      });
    expect((await signup("before-public")).status).toBe(403);

    const ordinaryPublic = await fetch(`${base}/api/auth/grants`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        subject: "anonymous",
        scope: "auth",
        roles: ["localPassword"],
      }),
    });
    expect(ordinaryPublic.status).toBe(200);
    expect((await signup("locked-public")).status).toBe(403);

    const locksResponse = await fetch(`${base}/api/auth/locks`, {
      headers: { Cookie: adminCookie },
    });
    const { locks } = (await locksResponse.json()) as {
      locks: Array<{ id: string; subject?: string; scope?: string }>;
    };
    const anonymousLock = locks.find(
      (lock) => lock.subject === "anonymous" && lock.scope === "auth",
    );
    expect(anonymousLock).toBeDefined();
    const removeLock = await fetch(
      `${base}/api/auth/locks/${encodeURIComponent(anonymousLock!.id)}`,
      { method: "DELETE", headers: { Cookie: adminCookie } },
    );
    expect(removeLock.status).toBe(204);
    expect((await signup("public-user")).status).toBe(201);
  });

  it("marks paired client cookies Secure when publicUrl is HTTPS", async () => {
    const dataDir = await makeTempDir();
    const running = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      publicUrl: "https://musicociel.example",
    });
    servers.push(running);
    const base = `http://127.0.0.1:${running.port}`;
    const bootstrapUrl = await running.getBootstrapUrl();
    const bootstrapSecret = bootstrapUrl
      ? (new URL(bootstrapUrl).searchParams.get("i") ?? undefined)
      : undefined;
    expect(bootstrapSecret).toBeTruthy();

    const signupRes = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "secure-cookie-admin",
        name: "Secure Cookie Admin",
        password: "admin-password-123",
        inviteSecret: bootstrapSecret,
      }),
    });
    expect(signupRes.status).toBe(201);
    const adminCookie = cookieFrom(signupRes);

    const pairRes = await fetch(`${base}/api/auth/devices/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        label: "Secure Cookie Display",
      }),
    });
    expect(pairRes.status).toBe(201);
    const { pairing } = (await pairRes.json()) as {
      pairing: { secret: string };
    };

    const redeemRes = await fetch(`${base}/api/auth/devices/pair/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: pairing.secret }),
    });
    expect(redeemRes.status).toBe(200);
    const setCookie = redeemRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^musicociel_device=/);
    expect(setCookie).toMatch(/;\s*Secure(?:;|$)/i);
  });

  it("revokes an expired pass socket during periodic access refresh", async () => {
    const dataDir = await makeTempDir();
    let now = Date.now();
    const running = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      testNow: () => now,
      testLiveAccessRefreshIntervalMs: 25,
    });
    servers.push(running);
    const base = `http://127.0.0.1:${running.port}`;
    const bootstrapUrl = await running.getBootstrapUrl();
    const bootstrapSecret = bootstrapUrl
      ? (new URL(bootstrapUrl).searchParams.get("i") ?? undefined)
      : undefined;
    expect(bootstrapSecret).toBeTruthy();

    const signupRes = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "expiry-admin",
        name: "Expiry Admin",
        password: "admin-password-123",
        inviteSecret: bootstrapSecret,
      }),
    });
    expect(signupRes.status).toBe(201);
    const adminCookie = cookieFrom(signupRes);

    const roomId = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${running.port}/ws`, {
        headers: { Cookie: adminCookie },
      });
      ws.on("error", reject);
      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "create", name: "Admin" }));
      });
      ws.on("message", (raw) => {
        const message = JSON.parse(raw.toString("utf8")) as {
          type: string;
          room?: string;
        };
        if (message.type === "created" && message.room) {
          ws.close();
          resolve(message.room);
        }
      });
    });

    const passCreate = await fetch(`${base}/api/auth/passes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        grants: [{ scope: `session:${roomId}`, roles: ["follower"] }],
        expiresInMinutes: 1,
      }),
    });
    expect(passCreate.status).toBe(201);
    const { pass } = (await passCreate.json()) as {
      pass: { secret: string };
    };
    const redeemRes = await fetch(`${base}/api/auth/passes/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: pass.secret }),
    });
    expect(redeemRes.status).toBe(200);
    const passCookie = cookieFrom(redeemRes);

    const guestSocket = new WebSocket(`ws://127.0.0.1:${running.port}/ws`, {
      headers: { Cookie: passCookie },
    });
    const guestJoined = new Promise<void>((resolve, reject) => {
      guestSocket.on("error", reject);
      guestSocket.on("open", () => {
        guestSocket.send(JSON.stringify({ type: "join", room: roomId }));
      });
      guestSocket.on("message", (raw) => {
        const message = JSON.parse(raw.toString("utf8")) as { type: string };
        if (message.type === "joined") resolve();
        if (message.type === "error")
          reject(new Error("Pass holder could not join the session"));
      });
    });
    await guestJoined;
    const guestClosed = new Promise<number>((resolve) => {
      guestSocket.once("close", (code) => resolve(code));
    });
    now += 61_000;
    let closeTimeout: ReturnType<typeof setTimeout> | undefined;
    const closeCode = await Promise.race([
      guestClosed,
      new Promise<number>((resolve) => {
        closeTimeout = setTimeout(() => resolve(-1), 1_000);
      }),
    ]);
    if (closeTimeout) clearTimeout(closeTimeout);
    expect(closeCode).toBe(4003);
  });

  it("supports 1-step bootstrap admin signup, Pass Links (O(1) revoke), Display Groups + booth operator rule, public library gating, and PAT mutation blocking", async () => {
    const dataDir = await makeTempDir();
    const running = await startServer({ dataDir, port: 0, host: "127.0.0.1" });
    servers.push(running);
    const base = `http://127.0.0.1:${running.port}`;

    // 1. Bootstrap invite -> 1-step create admin account (no anonymous admin device)
    const bootstrapUrl = await running.getBootstrapUrl();
    expect(bootstrapUrl).toContain("/auth/join?i=");
    const bootstrapSecret = new URL(bootstrapUrl!).searchParams.get("i")!;

    const signupRes = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        name: "Admin",
        password: "admin-password-123",
        inviteSecret: bootstrapSecret,
      }),
    });
    expect(signupRes.status).toBe(201);
    const adminCookie = cookieFrom(signupRes);
    expect(await running.getBootstrapUrl()).toBeUndefined();

    // Verify admin config
    const cfg = await fetch(`${base}/api/config`, {
      headers: { Cookie: adminCookie },
    }).then((r) => r.json());
    expect(cfg.isAdmin).toBe(true);
    expect(cfg.needsBootstrap).toBe(false);

    // 2. Create a managed private library as admin
    const libRes = await fetch(`${base}/api/libraries`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({ name: "hymns", public: false }),
    });
    expect(libRes.status).toBe(201);
    const { id: libraryId } = (await libRes.json()) as { id: string };

    // Anonymous cannot see private library
    const anonLibs = await fetch(`${base}/api/libraries`).then((r) => r.json());
    expect(anonLibs).toHaveLength(0);

    // 3. Pass Link for library:hymns:viewer -> O(1) pause & delete revocation
    const passCreate = await fetch(`${base}/api/auth/passes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        label: "Choir Guest",
        grants: [{ scope: `library:${libraryId}`, roles: ["viewer"] }],
        expiresInMinutes: 60,
      }),
    });
    expect(passCreate.status).toBe(201);
    const { pass: passLink } = (await passCreate.json()) as {
      pass: { id: string; secret: string };
    };

    const passRedeem = await fetch(`${base}/api/auth/passes/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: passLink.secret }),
    });
    expect(passRedeem.status).toBe(200);
    const guestCookie = cookieFrom(passRedeem);

    const guestLibs1 = await fetch(`${base}/api/libraries`, {
      headers: { Cookie: guestCookie },
    }).then((r) => r.json());
    expect(guestLibs1).toHaveLength(1);

    // Pause Pass Link -> immediate O(1) revocation
    await fetch(`${base}/api/auth/passes/${passLink.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({ disabled: true }),
    });
    const guestLibs2 = await fetch(`${base}/api/libraries`, {
      headers: { Cookie: guestCookie },
    }).then((r) => r.json());
    expect(guestLibs2).toHaveLength(0);

    // 4. Pair a Display Client, create a Display Group, grant cast to a booth operator user
    const pairRes = await fetch(`${base}/api/auth/devices/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        label: "Front Projector",
      }),
    });
    expect(pairRes.status).toBe(201);
    const { pairing } = (await pairRes.json()) as {
      pairing: { secret: string };
    };
    const pairedRes = await fetch(`${base}/api/auth/devices/pair/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: pairing.secret }),
    });
    expect(pairedRes.status).toBe(200);
    const displayCookie = cookieFrom(pairedRes);
    const { device: displayDevice } = (await pairedRes.json()) as {
      device: { id: string; code: string; label: string };
    };

    // Create Display Group containing Front Projector
    const dgRes = await fetch(`${base}/api/display-groups`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        name: "Sanctuary",
        displayClientIds: [displayDevice.id],
      }),
    });
    expect(dgRes.status).toBe(201);
    const { displayGroup } = (await dgRes.json()) as {
      displayGroup: { id: string };
    };
    const displayMeBefore = (await fetch(`${base}/api/displays/me`, {
      headers: { Cookie: displayCookie },
    }).then((r) => r.json())) as { display: boolean };
    expect(displayMeBefore.display).toBe(true);
    const joinRedirect = (await fetch(`${base}/api/auth/ui/resolve-join`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: displayCookie },
      body: JSON.stringify({ kind: "device", deviceId: displayDevice.id }),
    }).then((r) => r.json())) as { redirect: string };
    expect(joinRedirect.redirect).toBe("/#/display");
    const otherGroupRes = await fetch(`${base}/api/display-groups`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        name: "Other Display Group",
        displayClientIds: [],
      }),
    });
    expect(otherGroupRes.status).toBe(201);
    const { displayGroup: otherGroup } = (await otherGroupRes.json()) as {
      displayGroup: { id: string };
    };

    // Create booth operator user & grant displayGroup:<id>:cast
    const techRes = await fetch(`${base}/api/auth/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        username: "booth",
        name: "Booth Tech",
        password: "booth-password-123",
      }),
    });
    expect(techRes.status).toBe(201);
    const techUser = (await techRes.json()) as { id: string };
    await fetch(`${base}/api/auth/grants`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        subject: `user:${techUser.id}`,
        scope: `displayGroup:${displayGroup.id}`,
        roles: ["cast"],
      }),
    });
    const techLogin = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "booth",
        password: "booth-password-123",
      }),
    });
    const techCookie = cookieFrom(techLogin);

    // Create a live session as admin over WebSocket and cast it to Sanctuary Display Group
    const roomId = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${running.port}/ws`, {
        headers: { Cookie: adminCookie },
      });
      ws.on("error", reject);
      ws.on("open", () => {
        ws.send(
          JSON.stringify({
            type: "create",
            name: "Admin",
            title: "Sunday Service",
          }),
        );
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as {
          type: string;
          room?: string;
        };
        if (msg.type === "created" && msg.room) {
          ws.close();
          resolve(msg.room);
        }
      });
    });

    // Before casting: booth tech has NO rights on the session
    const techSessionsBefore = await fetch(`${base}/api/sessions`, {
      headers: { Cookie: techCookie },
    }).then((r) => r.json());
    expect(techSessionsBefore).toHaveLength(0);

    // Cast session to Sanctuary Display Group
    const castRes = await fetch(
      `${base}/api/display-groups/${displayGroup.id}/session`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
        },
        body: JSON.stringify({ room: roomId }),
      },
    );
    expect(castRes.status).toBe(200);

    // Display sees the cast room via /api/displays/me
    const displayMe = await fetch(`${base}/api/displays/me`, {
      headers: { Cookie: displayCookie },
    }).then((r) => r.json());
    expect(displayMe.display).toBe(true);
    expect(displayMe.room).toBe(roomId);

    // Booth tech immediately gets `operator` (and `follower`), NEVER `host`!
    const techSessionsDuring = (await fetch(`${base}/api/sessions`, {
      headers: { Cookie: techCookie },
    }).then((r) => r.json())) as Array<{ id: string; roles: string[] }>;
    expect(techSessionsDuring).toHaveLength(1);
    expect(techSessionsDuring[0]!.roles).toContain("operator");
    expect(techSessionsDuring[0]!.roles).toContain("follower");
    expect(techSessionsDuring[0]!.roles).not.toContain("host");

    const displaySocket = new WebSocket(`ws://127.0.0.1:${running.port}/ws`, {
      headers: { Cookie: displayCookie },
    });
    const displayJoined = new Promise<void>((resolve, reject) => {
      displaySocket.on("error", reject);
      displaySocket.on("open", () => {
        displaySocket.send(JSON.stringify({ type: "join", room: roomId }));
      });
      displaySocket.on("message", (raw) => {
        const message = JSON.parse(raw.toString("utf8")) as { type: string };
        if (message.type === "joined") resolve();
        if (message.type === "error")
          reject(new Error("Display could not join the cast session"));
      });
    });
    await displayJoined;
    const displayClosed = new Promise<number>((resolve) => {
      displaySocket.once("close", (code) => resolve(code));
    });
    const updateGroupRes = await fetch(
      `${base}/api/display-groups/${displayGroup.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
        },
        body: JSON.stringify({ displayClientIds: [] }),
      },
    );
    expect(updateGroupRes.status).toBe(200);
    let closeTimeout: ReturnType<typeof setTimeout> | undefined;
    const displayCloseCode = await Promise.race([
      displayClosed,
      new Promise<number>((resolve) => {
        closeTimeout = setTimeout(() => resolve(-1), 1_000);
      }),
    ]);
    if (closeTimeout) clearTimeout(closeTimeout);
    expect(displayCloseCode).toBe(4003);
    const displayMeAfterRemoval = (await fetch(`${base}/api/displays/me`, {
      headers: { Cookie: displayCookie },
    }).then((r) => r.json())) as { display: boolean };
    expect(displayMeAfterRemoval.display).toBe(false);

    const addToOtherGroupRes = await fetch(
      `${base}/api/display-groups/${otherGroup.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
        },
        body: JSON.stringify({ displayClientIds: [displayDevice.id] }),
      },
    );
    expect(addToOtherGroupRes.status).toBe(200);
    const displayMeAfterAdd = (await fetch(`${base}/api/displays/me`, {
      headers: { Cookie: displayCookie },
    }).then((r) => r.json())) as { display: boolean };
    expect(displayMeAfterAdd.display).toBe(true);

    // Booth tech can uncast -> immediately loses `operator`
    const uncastRes = await fetch(
      `${base}/api/display-groups/${displayGroup.id}/session`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: techCookie,
        },
        body: JSON.stringify({ room: null }),
      },
    );
    expect(uncastRes.status).toBe(200);
    const techSessionsAfter = await fetch(`${base}/api/sessions`, {
      headers: { Cookie: techCookie },
    }).then((r) => r.json());
    expect(techSessionsAfter).toHaveLength(0);

    // 5. PATs cannot mutate auth or display-group assignments
    const patCreate = await fetch(`${base}/api/auth/tokens`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({ label: "CI Token" }),
    });
    expect(patCreate.status).toBe(201);
    const { token: patToken } = (await patCreate.json()) as { token: string };

    const patCast = await fetch(
      `${base}/api/display-groups/${displayGroup.id}/session`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${patToken}`,
        },
        body: JSON.stringify({ room: roomId }),
      },
    );
    expect(patCast.status).toBe(403);

    const patGroup = await fetch(`${base}/api/auth/groups`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${patToken}`,
      },
      body: JSON.stringify({ name: "Evil" }),
    });
    expect(patGroup.status).toBe(403);

    const patDisplayGroups = await fetch(`${base}/api/display-groups`, {
      headers: { Authorization: `Bearer ${patToken}` },
    });
    expect(patDisplayGroups.status).toBe(403);
    expect(await patDisplayGroups.json()).toEqual({ error: "forbidden" });
  });
});
