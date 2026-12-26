#!/usr/bin/env node
import {
  cliUsageText,
  defaultDataDir,
  runCli,
  runPublishCli,
  runUsersCli,
} from "../lib/server.js";

const args = process.argv.slice(2);
if (args[0] === "users") {
  const code = await runUsersCli(args.slice(1), defaultDataDir());
  process.exit(code);
} else if (args[0] === "publish") {
  const code = await runPublishCli(args.slice(1));
  process.exit(code);
} else if (args.includes("-h") || args.includes("--help")) {
  console.log(cliUsageText());
} else {
  const server = await runCli(args);
  const stop = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
