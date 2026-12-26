import { join } from "node:path";
import { userSubject } from "@musicociel/auth";
import { createAccountStore, createDeviceAuth } from "@musicociel/auth/server";
import { expandRights } from "../protocol/rights.js";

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
    "  list                                 List local accounts",
    "  add <username> --password <pw>       Create a local account",
    "      [--name <displayName>] [--email <email>] [--groups g1,g2] [--admin]",
    "  passwd <username> --password <pw>    Change a local account password",
    "  groups <username> <g1,g2|none>       Set local account groups",
    "  remove <username>                    Remove a local account",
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
  let password: string | undefined;
  let groupsArg: string | undefined;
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
      if (arg === "--password" || arg.startsWith("--password=")) {
        const parsed = parseFlagValue(args, i, "--password");
        password = parsed.value;
        i = parsed.nextIndex;
        continue;
      }
      if (arg === "--groups" || arg.startsWith("--groups=")) {
        const parsed = parseFlagValue(args, i, "--groups");
        groupsArg = parsed.value;
        i = parsed.nextIndex;
        continue;
      }
      if (arg === "--admin") {
        grantAdmin = true;
        continue;
      }
      if (arg.startsWith("-")) {
        throw new Error(`Unknown option: ${arg}`);
      }
      positional.push(arg);
    }

    const command = positional[0];
    if (!command) {
      write(usersCliUsageText());
      return 1;
    }

    const accounts = await createAccountStore(join(dataDir, "auth"));
    const auth = await createDeviceAuth({
      dataDir,
      expandRights,
      manageRightFor: (scope) =>
        scope.startsWith("display:")
          ? { scope: "server", right: "admin" }
          : { scope, right: "admin" },
    });

    if (command === "list") {
      const users = accounts.listUsers();
      if (users.length === 0) {
        write("No local users.");
        return 0;
      }
      for (const user of users) {
        const isAdmin = auth
          .rightsForSubject(userSubject(user.id), "server")
          .has("admin");
        const tags = [
          ...(isAdmin ? ["server:admin"] : []),
          ...(user.groups.length > 0
            ? [`groups=${user.groups.join(",")}`]
            : []),
          ...(user.disabled ? ["disabled"] : []),
        ];
        write(
          `${user.id} (${user.name})${tags.length > 0 ? ` [${tags.join(" ")}]` : ""}`,
        );
      }
      return 0;
    }

    if (command === "add") {
      const username = positional[1];
      if (!username) throw new Error("Missing <username>");
      if (!password)
        throw new Error("Missing --password <pw> (minimum 8 characters)");
      const groups = groupsArg
        ? groupsArg
            .split(",")
            .map((g) => g.trim())
            .filter(Boolean)
        : [];
      const created = await accounts.createUser({
        id: username,
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        password,
        groups,
      });
      if (grantAdmin) {
        await auth.seedAdmins([userSubject(created.id)]);
      }
      write(
        `Created user "${created.id}"${grantAdmin ? " with server:admin" : ""}.`,
      );
      return 0;
    }

    if (command === "passwd") {
      const username = positional[1];
      if (!username) throw new Error("Missing <username>");
      if (!password)
        throw new Error("Missing --password <pw> (minimum 8 characters)");
      const ok = await accounts.setPassword(username, password);
      if (!ok) throw new Error(`User "${username}" not found`);
      write(`Updated password for "${username}".`);
      return 0;
    }

    if (command === "groups") {
      const username = positional[1];
      const rawGroups = positional[2];
      if (!username || rawGroups === undefined)
        throw new Error(
          "Usage: musicociel users groups <username> <g1,g2|none>",
        );
      const groups =
        rawGroups === "none" || rawGroups === "--"
          ? []
          : rawGroups
              .split(",")
              .map((g) => g.trim())
              .filter(Boolean);
      const updated = await accounts.updateUser(username, { groups });
      if (!updated) throw new Error(`User "${username}" not found`);
      write(
        `Updated groups for "${updated.id}": ${updated.groups.length > 0 ? updated.groups.join(", ") : "(none)"}.`,
      );
      return 0;
    }

    if (command === "remove") {
      const username = positional[1];
      if (!username) throw new Error("Missing <username>");
      const deleted = await accounts.deleteUser(username);
      if (!deleted) throw new Error(`User "${username}" not found`);
      write(`Removed user "${username}".`);
      return 0;
    }

    throw new Error(`Unknown users command: ${command}`);
  } catch (error) {
    writeErr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
