import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { z } from "zod";

import { getSelfRestartSpec } from "../config/env-registry.js";
import { getLogger } from "../util/logger.js";
import { ConflictError, InternalError } from "./routes/errors.js";

const log = getLogger("self-restart");

const execFileAsync = promisify(execFile);

/** Sits above the CLI's own wait for its detached process to begin. */
const LAUNCH_TIMEOUT_MS = 30_000;

const selfRestartSchema = z.object({
  command: z.tuple([z.string().min(1)]).rest(z.string()),
  /** Names of variables the CLI must not inherit from this process. */
  unsetEnv: z.array(z.string()),
  /** Where the CLI finds its files, which this process may not have been told. */
  setEnv: z.record(z.string(), z.string()),
});

/** Changes on every start, so a client can tell a restarted assistant apart. */
export const PROCESS_STARTED_AT = new Date(
  performance.timeOrigin,
).toISOString();

function readSelfRestart(): z.infer<typeof selfRestartSchema> {
  const raw = getSelfRestartSpec();
  if (!raw) {
    throw new ConflictError(
      "This assistant can't restart itself. Restart it on the machine it runs on.",
    );
  }
  return selfRestartSchema.parse(JSON.parse(raw));
}

/**
 * Hand the restart to the CLI, which runs it in a process that outlives this
 * one. Resolves once that process is up; the assistant stops shortly after.
 */
export async function beginSelfRestart(): Promise<void> {
  const { command, unsetEnv, setEnv } = readSelfRestart();
  const [file, ...args] = command;
  const env = { ...process.env };
  for (const name of unsetEnv) {
    delete env[name];
  }
  Object.assign(env, setEnv);
  try {
    await execFileAsync(file, args, {
      env,
      timeout: LAUNCH_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch (err) {
    log.error({ err }, "Could not launch the restart");
    throw new InternalError("The restart could not be started.");
  }
  log.info("Restart requested; stopping shortly");
}
