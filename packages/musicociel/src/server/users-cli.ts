import { join } from "node:path";
import { userSubject } from "@musicociel/auth";
import { createAccountStore, createAuth } from "@musicociel/auth/server";
import { appLink } from "../core/app-link.js";
import { createMusicocielAuthPolicy } from "../protocol/rights.js";
import { createGitAdminStore } from "./admin-store.js";
import { loadServerConfig, readSecretFile } from "./config.js";

function parseFlagValue(
  args: readonly string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const token = args[index] ?? "";
  if (token.startsWith(`${flag}=`)) {
    return { value: token.slice(flag.length + 1), nextIndex: index };
  }
  const value = args[index + 1];
  if (value === undefined) throw new Error(`Missing value for ${flag}`);
  return { value, nextIndex: index + 1 };
}

export function usersCliUsageText(): string {
  return [
    "Usage: musicociel users <command> [options]",
    "",
    "Commands:",
    "  list                                 List user accounts",
    "  add <username> [options]             Create a local account",
    "      [--name <displayName>] [--email <email>] [--admin]",
    "  reset-link <username|id>             Create a set-password link",
    "  passwd <username|id> [options]       Change a local account password",
    "  remove <username|id>                 Remove a user account and its grants",
    "",
    "Password input (for add / passwd):",
    "  --password-stdin                     Read password from stdin (recommended)",
    "  --password-file <path>               Read password from a file",
    "  The input is used exactly: a newline at the end is part of the password.",
    "",
    "Global options:",
    "  --data <dir>                         Data directory",
  ].join("\n");
}

export async function runUsersCli(
  args: readonly string[],
  defaultDataDir: string,
  io: {
    write?: (line: string) => void;
    error?: (line: string) => void;
  } = {},
): Promise<number> {
  const write = io.write ?? ((line: string) => console.log(line));
  const writeErr = io.error ?? ((line: string) => console.error(line));

  let dataDir = defaultDataDir;
  let name: string | undefined;
  let email: string | undefined;
  let passwordStdin = false;
  let passwordFile: string | undefined;
  let grantAdmin = false;
  const positional: string[] = [];

  try {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      if (arg === "-h" || arg === "--help") {
        write(usersCliUsageText());
        return 0;
      }
      if (arg === "--data" || arg.startsWith("--data=")) {
        const parsed = parseFlagValue(args, i, "--data");
        dataDir = parsed.value;
        i = parsed.nextIndex;
        continue;
      }
      if (arg === "--name" || arg.startsWith("--name=")) {
        const parsed = parseFlagValue(args, i, "--name");
        name = parsed.value;
        i = parsed.nextIndex;
        continue;
      }
      if (arg === "--email" || arg.startsWith("--email=")) {
        const parsed = parseFlagValue(args, i, "--email");
        email = parsed.value;
        i = parsed.nextIndex;
        continue;
      }
      if (arg === "--password-stdin") {
        passwordStdin = true;
        continue;
      }
      if (arg === "--password-file" || arg.startsWith("--password-file=")) {
        const parsed = parseFlagValue(args, i, "--password-file");
        passwordFile = parsed.value;
        i = parsed.nextIndex;
        continue;
      }
      if (arg === "--admin") {
        grantAdmin = true;
        continue;
      }
      if (arg.startsWith("-")) {
        // The value may be a password.
        throw new Error(`Unknown option: ${arg.split("=", 1)[0]!}`);
      }
      positional.push(arg);
    }

    const command = positional[0];
    if (!command) {
      write(usersCliUsageText());
      return 1;
    }

    const adminStore = await createGitAdminStore(dataDir);
    const accounts = await createAccountStore(join(dataDir, "auth"), {
      store: adminStore,
    });
    const auth = await createAuth({
      dataDir,
      store: adminStore,
      policy: createMusicocielAuthPolicy(),
      isUserActive: (userId) => {
        const u = accounts.getUser(userId);
        return Boolean(u && !u.disabled);
      },
    });

    if (command === "list") {
      const users = accounts.listUsers();
      if (users.length === 0) {
        write("No users.");
        return 0;
      }
      for (const user of users) {
        const isAdmin = auth.can(
          {
            user: {
              id: user.id,
              name: user.name,
              identities: user.identities,
              groups: [],
            },
          },
          "server",
          "admin",
        );
        const providers = [
          ...(user.localUsername ? [`local:${user.localUsername}`] : []),
          ...user.identities.map(
            (i) => `oidc:${i.provider}:${i.username ?? i.subject}`,
          ),
        ];
        const tags = [
          ...(isAdmin ? ["server:admin"] : []),
          ...(providers.length > 0 ? [providers.join(",")] : []),
          ...(user.disabled ? ["disabled"] : []),
        ];
        write(
          `${user.localUsername ?? user.id} (${user.name})${tags.length > 0 ? ` [${tags.join(" ")}]` : ""}`,
        );
      }
      return 0;
    }

    async function resolvePassword(): Promise<string | undefined> {
      if (passwordStdin) {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(
            typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer),
          );
        }
        return Buffer.concat(chunks).toString("utf8");
      }
      return passwordFile === undefined
        ? undefined
        : readSecretFile(process.cwd(), passwordFile, "--password-file");
    }

    if (command === "add") {
      const username = positional[1];
      if (!username) throw new Error("Missing <username>");
      const resolvedPassword = await resolvePassword();
      const created = await accounts.createUser({
        username,
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(resolvedPassword ? { password: resolvedPassword } : {}),
      });
      if (grantAdmin) {
        await auth.seedAdmins([userSubject(created.id)]);
      }
      write(
        `Created user "${created.localUsername ?? created.id}" (id=${created.id})${grantAdmin ? " with server:admin" : ""}.`,
      );
      return 0;
    }

    if (command === "reset-link") {
      const target = positional[1];
      if (!target) throw new Error("Missing <username|id>");
      const user =
        accounts.getUser(target) ?? accounts.findUserByLocalUsername(target);
      if (!user) throw new Error(`User "${target}" not found`);
      const { publicUrl } = await loadServerConfig(dataDir);
      if (!publicUrl) throw new Error("publicUrl must be configured");
      const expiresInMs = accounts.hasLocalPassword(user.id)
        ? 60 * 60 * 1000
        : 24 * 60 * 60 * 1000;
      const token = await accounts.createUserToken({
        userId: user.id,
        purpose: "password-reset",
        expiresInMs,
      });
      if (!token) throw new Error(`User "${target}" not found`);
      write(appLink(publicUrl, "/login", { reset: token.token }));
      return 0;
    }

    if (command === "passwd") {
      const target = positional[1];
      if (!target) throw new Error("Missing <username|id>");
      const resolvedPassword = await resolvePassword();
      if (!resolvedPassword)
        throw new Error(
          "Missing password (pass --password-stdin or --password-file)",
        );
      const ok = await accounts.setPassword(target, resolvedPassword);
      if (!ok) throw new Error(`User "${target}" not found`);
      write(`Updated password for "${target}".`);
      return 0;
    }

    if (command === "remove") {
      const target = positional[1];
      if (!target) throw new Error("Missing <username|id>");
      const existing =
        accounts.getUser(target) ?? accounts.findUserByLocalUsername(target);
      if (!existing) throw new Error(`User "${target}" not found`);
      await auth.removeSubjectAsSystem(userSubject(existing.id));
      await accounts.deleteUser(existing.id);
      await accounts.revokeUserSessions(existing.id);
      await accounts.revokeUserPats(existing.id);
      write(`Removed user "${existing.localUsername ?? existing.id}".`);
      return 0;
    }

    throw new Error(`Unknown users command: ${command}`);
  } catch (error) {
    writeErr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
