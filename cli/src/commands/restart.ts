import { readFileSync } from "fs";

import { type CliInvocation, runSleep, runWake } from "@vellumai/local-mode";

import { resolveTargetAssistant } from "../lib/assistant-config.js";
import { parseAssistantTargetArg } from "../lib/assistant-target-args.js";
import { relaunchDetached } from "../lib/detached-process.js";
import { isCompiledCli } from "../lib/local.js";

const DETACHED_LOG_FILE = "restart.log";
const DETACHED_START_TIMEOUT_MS = 20_000;
const STARTED_LINE = "Restarting ";

/**
 * The assistant requests its own restart and still has to answer the client
 * that asked, so the stop waits this long before it begins.
 */
const REPLY_GRACE_MS = 1_000;

function selfInvocation(): CliInvocation {
  return isCompiledCli()
    ? { command: process.execPath, baseArgs: [] }
    : { command: process.execPath, baseArgs: [process.argv[1]] };
}

function printHelp(): void {
  console.log("Usage: vellum restart [<name>] [options]");
  console.log("");
  console.log(
    "Stop the assistant and gateway processes, then start them again. Runs",
  );
  console.log(
    "`vellum sleep --force` followed by `vellum wake`, so an active phone call",
  );
  console.log("is cut off. Exits with status 1 if either step fails.");
  console.log("");
  console.log("Arguments:");
  console.log(
    "  <name>    Name of the assistant to restart (default: active or only local)",
  );
  console.log("");
  console.log("Options:");
  console.log(
    "  -d, --detach  Restart from a separate background process and return as soon",
  );
  console.log(
    "                as it has begun. Progress is written to restart.log.",
  );
  console.log("");
  console.log("Examples:");
  console.log("  $ vellum restart");
  console.log("  $ vellum restart my-assistant");
  console.log("  $ vellum restart my-assistant --detach");
}

async function restartDetached(assistantId: string): Promise<void> {
  const { ready, logPath } = await relaunchDetached({
    args: ["restart", assistantId],
    logFile: DETACHED_LOG_FILE,
    timeoutMs: DETACHED_START_TIMEOUT_MS,
    isReady: (path) => {
      try {
        return readFileSync(path, "utf-8").includes(STARTED_LINE);
      } catch {
        return false;
      }
    },
  });
  if (!ready) {
    console.error(`Error: the restart did not begin. See ${logPath}`);
    process.exit(1);
  }
  console.log(`Restart of ${assistantId} has begun. Progress: ${logPath}`);
}

export async function restart(): Promise<void> {
  const args = process.argv.slice(3);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    process.exit(0);
  }

  const { assistantId, cloud } = resolveTargetAssistant(
    parseAssistantTargetArg(args),
  );
  if (cloud && cloud !== "local" && cloud !== "docker") {
    console.error(
      `Error: 'vellum restart' only works with local and docker assistants. '${assistantId}' is a ${cloud} instance.`,
    );
    process.exit(1);
  }

  if (args.includes("--detach") || args.includes("-d")) {
    await restartDetached(assistantId);
    return;
  }

  console.log(`${STARTED_LINE}${assistantId}...`);
  await new Promise((resolve) => setTimeout(resolve, REPLY_GRACE_MS));

  const cli = selfInvocation();
  const stopped = await runSleep(cli, assistantId);
  if (!stopped.ok) {
    console.error(`Error: could not stop the assistant: ${stopped.error}`);
  }
  // A stop that failed partway can leave services down, and wake only starts
  // what is not running.
  const started = await runWake(cli, assistantId);
  if (!started.ok) {
    console.error(`Error: could not start the assistant: ${started.error}`);
  }
  if (!stopped.ok || !started.ok) {
    process.exit(1);
  }
  console.log("Restart complete.");
}
