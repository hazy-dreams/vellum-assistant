/**
 * Stops a test run that can see this assistant's live files or services.
 *
 * Commands the assistant starts are handed its live addresses, and a package's
 * own test preload only loads when `bun test` starts in that package's folder.
 * Started anywhere else, a test that empties "its" workspace empties the real
 * one. This guard travels in `BUN_OPTIONS`, so it loads from every folder and
 * in every checkout.
 */

/** Everything in a child's environment that leads to the live assistant. */
export const LIVE_ENV_VARS = [
  "VELLUM_WORKSPACE_DIR",
  "VELLUM_DATA_DIR",
  "VELLUM_BACKUP_DIR",
  "VELLUM_BACKUP_KEY_PATH",
  "GATEWAY_SECURITY_DIR",
  "CREDENTIAL_SECURITY_DIR",
  "CES_BOOTSTRAP_SOCKET_DIR",
  "ASSISTANT_IPC_SOCKET_DIR",
  "GATEWAY_IPC_SOCKET_DIR",
  "INTERNAL_GATEWAY_BASE_URL",
  "GATEWAY_INTERNAL_URL",
  "GATEWAY_PORT",
  "RUNTIME_HTTP_PORT",
  "CES_CREDENTIAL_URL",
  "QDRANT_HTTP_PORT",
  "QDRANT_URL",
] as const;

const PRELOAD_PREFIX = "--preload=data:text/javascript;base64,";

// Also how the guard recognizes its own preload among others.
const REFUSAL =
  "Refusing to run tests: this shell points at the live assistant, so a test could change or delete its real data.";

// Plain JavaScript with no imports from this repo: it runs inside whatever
// project the command is testing.
const GUARD_SOURCE = String.raw`
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const isTest =
  process.env.NODE_ENV === "test" ||
  process.env.BUN_TEST === "1" ||
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(Bun.main);

if (isTest) {
  // The assistant's own repo has a stricter guard. Its packages preload it, but
  // only when the test starts in the package's folder.
  for (let dir of [process.cwd(), dirname(Bun.main)]) {
    for (; dir !== dirname(dir); dir = dirname(dir)) {
      const repoGuard = join(dir, "scripts", "testbox", "guard.ts");
      if (existsSync(repoGuard)) {
        await import(pathToFileURL(repoGuard).href);
      }
    }
  }

  const canonical = (path) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const tempRoots = [tmpdir(), "/tmp"].flatMap((dir) => [resolve(dir), canonical(dir)]);
  // Port 1 is how tests say "no server".
  const isLive = (value) =>
    Boolean(value) &&
    value !== "1" &&
    !(
      isAbsolute(value) &&
      tempRoots.some((root) => canonical(value).startsWith(root + sep))
    );

  // A package's own preload runs before this one and may already have replaced
  // process.env. A child started without an explicit env still receives the
  // original values, so ask one what it sees.
  const printEnv =
    process.platform === "win32" ? ["cmd.exe", "/d", "/c", "set"] : ["/usr/bin/env"];
  let inherited;
  try {
    inherited = Bun.spawnSync(printEnv, { windowsHide: true }).stdout.toString();
  } catch (error) {
    console.error("Refusing to run tests: could not check for live settings with " + printEnv[0] + ".", error);
    process.exit(1);
  }
  const live = ${JSON.stringify(LIVE_ENV_VARS)}.filter(
    (name) =>
      isLive(process.env[name]) ||
      isLive(inherited.match(new RegExp("^" + name + "=(.*)$", "m"))?.[1]),
  );

  if (live.length > 0) {
    const unset = live.filter((name) => name !== "QDRANT_HTTP_PORT");
    console.error(
      [
        "",
        ${JSON.stringify(REFUSAL)},
        "Live settings found: " + live.join(", "),
        "Run the same command again from the package's own folder, with this in front:",
        "",
        "  env " + unset.map((name) => "-u " + name + " ").join("") + "QDRANT_HTTP_PORT=1",
        "",
      ].join("\n"),
    );
    process.exit(1);
  }

  // The run is isolated. Helpers a test starts get addresses the test made up.
  process.env.BUN_OPTIONS = (process.env.BUN_OPTIONS ?? "")
    .split(" ")
    .filter((option) => {
      const encoded = option.split(${JSON.stringify(PRELOAD_PREFIX)})[1];
      return !encoded || !Buffer.from(encoded, "base64").includes(${JSON.stringify(REFUSAL)});
    })
    .join(" ")
    .trim();
}
`;

// Base64 in a data URL: no file that can go missing (Bun refuses to start when
// a preload is absent), and nothing a shell or a path with spaces can split.
const GUARD_OPTION =
  PRELOAD_PREFIX + Buffer.from(GUARD_SOURCE).toString("base64");

/** Returns `env` with the guard added, keeping any Bun options already set. */
export function withTestEnvGuard<T extends NodeJS.ProcessEnv>(
  env: T,
): T & { BUN_OPTIONS: string } {
  const existing = env.BUN_OPTIONS?.trim();
  if (existing?.includes(GUARD_OPTION)) {
    return { ...env, BUN_OPTIONS: existing };
  }
  return {
    ...env,
    BUN_OPTIONS: existing ? `${existing} ${GUARD_OPTION}` : GUARD_OPTION,
  };
}
