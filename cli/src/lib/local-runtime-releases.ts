import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";

import { isValidReleaseVersion } from "@vellumai/local-mode";
import { z } from "zod";

import type {
  AssistantEntry,
  LocalInstanceResources,
} from "./assistant-config.js";
import { findAssistantByName, saveAssistantEntry } from "./assistant-config.js";
import {
  ensureBunInstalled,
  envWithBunPath,
  getLocalRuntimeInstallDir,
  getLocalRuntimesDir,
  hasLocalRuntimeComponents,
  isCompiledCli,
  resolveBunExecutable,
  stopLocalProcesses,
} from "./local.js";
import { assertOutsideShellGuard } from "./shell-guard.js";
import { waitForReady } from "./upgrade-lifecycle.js";
import { stripVersionPrefix } from "./version-compat.js";

const DEFAULT_RELEASES_REPO = "hazy-dreams/vellum-assistant";

/** Workspaces a runtime release installs: the three services, the CLI and the web app. */
const RUNTIME_WORKSPACES = [
  "@vellumai/assistant",
  "@vellumai/vellum-gateway",
  "@vellumai/credential-executor",
  "@vellumai/cli",
  "@vellumai/web",
];

/** Present only in releases whose CLI installs updates from GitHub releases. */
const RELEASE_UPDATER_FILE = join(
  "cli",
  "src",
  "lib",
  "local-runtime-releases.ts",
);

export interface LocalRuntime {
  version?: string;
  installDir?: string;
}

/** GitHub repository (`owner/name`) whose releases local assistants install. */
export function getReleasesRepo(): string {
  return process.env.VELLUM_RELEASES_REPO || DEFAULT_RELEASES_REPO;
}

/** Normalize a user- or API-supplied version into the repository's `vX.Y.Z` tag form. */
export function toReleaseTag(version: string): string {
  if (version === "latest" || !isValidReleaseVersion(version)) {
    throw new Error(
      `Invalid release version '${version}': expected a release tag like v1.2.3.`,
    );
  }
  return `v${stripVersionPrefix(version)}`;
}

const LatestReleaseSchema = z.object({ tag_name: z.string() });

export async function fetchLatestReleaseTag(
  repo: string = getReleasesRepo(),
): Promise<string> {
  const resp = await fetch(
    `https://api.github.com/repos/${repo}/releases/latest`,
    {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!resp.ok) {
    throw new Error(
      `Could not look up the latest release of ${repo} (HTTP ${resp.status}).`,
    );
  }
  const parsed = LatestReleaseSchema.safeParse(await resp.json());
  if (!parsed.success) {
    throw new Error(`The latest release of ${repo} has no tag.`);
  }
  return toReleaseTag(parsed.data.tag_name);
}

/**
 * The git checkout this CLI runs from, when it is one (a `./setup.sh`
 * install). A first upgrade replaces it, so it is that upgrade's rollback
 * target.
 */
export function currentSourceTree(): string | undefined {
  const root = join(import.meta.dir, "..", "..", "..");
  return hasLocalRuntimeComponents(root) ? root : undefined;
}

/**
 * Folder release `tag` installs into. A reinstall of the running version
 * gets a second folder, so the live one is untouched until the switch and
 * stays the rollback target.
 */
export function releaseInstallDir(
  resources: LocalInstanceResources,
  tag: string,
): string {
  const dir = getLocalRuntimeInstallDir(resources, tag);
  return dir === resources.runtimeInstallDir ? `${dir}-reinstall` : dir;
}

export function runtimeCliEntry(installDir: string): string {
  return join(installDir, "cli", "src", "index.ts");
}

function isInstalledRuntime(installDir: string): boolean {
  return (
    hasLocalRuntimeComponents(installDir) &&
    existsSync(runtimeCliEntry(installDir)) &&
    existsSync(join(installDir, "clients", "web", "dist", "index.html"))
  );
}

function runStep(
  label: string,
  args: string[],
  cwd: string,
  command: string = resolveBunExecutable(),
): void {
  console.log(`   ${label}...`);
  const result = spawnSync(command, args, {
    cwd,
    env: envWithBunPath(process.env),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
      .trim()
      .split("\n")
      .slice(-20)
      .join("\n");
    const detail =
      output || result.error?.message || `exit code ${result.status}`;
    throw new Error(`${label} failed:\n${detail}`);
  }
}

async function downloadReleaseSource(
  repo: string,
  tag: string,
  destDir: string,
): Promise<void> {
  const url = `https://github.com/${repo}/archive/refs/tags/${tag}.tar.gz`;
  console.log(`   Downloading ${url}...`);
  const resp = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!resp.ok) {
    throw new Error(
      `Downloading ${tag} from ${repo} failed (HTTP ${resp.status}).`,
    );
  }
  const archive = `${destDir}.tar.gz`;
  writeFileSync(archive, Buffer.from(await resp.arrayBuffer()));
  try {
    runStep(
      "Unpacking",
      ["-xzf", archive, "-C", destDir, "--strip-components=1"],
      destDir,
      "tar",
    );
  } finally {
    rmSync(archive, { force: true });
  }
}

/**
 * Download release `version` of {@link getReleasesRepo} and build it into
 * its own directory beside the assistant's other runtimes. The directory
 * only appears once the build and its checks pass, so an existing one is
 * reused unless `force` is set.
 */
export async function installLocalRuntime(
  resources: LocalInstanceResources,
  version: string,
  options: { force?: boolean } = {},
): Promise<Required<LocalRuntime>> {
  assertOutsideShellGuard();
  const tag = toReleaseTag(version);
  const installDir = releaseInstallDir(resources, tag);
  if (!options.force && isInstalledRuntime(installDir)) {
    console.log(`   ${tag} is already installed at ${installDir}`);
    return { version: tag, installDir };
  }

  ensureBunInstalled();
  const staging = `${installDir}.partial`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    await downloadReleaseSource(getReleasesRepo(), tag, staging);
    if (!existsSync(join(staging, RELEASE_UPDATER_FILE))) {
      throw new Error(
        `${tag} predates updates from ${getReleasesRepo()} releases, so its \`vellum upgrade\` would not update from them. Pick a newer release.`,
      );
    }
    runStep(
      "Installing packages",
      [
        "install",
        "--frozen-lockfile",
        ...RUNTIME_WORKSPACES.flatMap((name) => ["--filter", name]),
      ],
      staging,
    );
    runStep(
      "Building the web app",
      ["run", "build"],
      join(staging, "clients", "web"),
    );
    runStep(
      "Generating bundled catalogs",
      ["run", "sync:bundled-catalog"],
      join(staging, "assistant"),
    );
    runStep(
      "Checking the CLI starts",
      [runtimeCliEntry(staging), "--version"],
      staging,
    );
    if (!isInstalledRuntime(staging)) {
      throw new Error(
        `${tag} built without the assistant, gateway, credential executor, CLI or web app.`,
      );
    }
    rmSync(installDir, { recursive: true, force: true });
    renameSync(staging, installDir);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  console.log(`   Installed ${tag} at ${installDir}`);
  return { version: tag, installDir };
}

/** Installed runtimes of this assistant other than the `keep` directories. */
export function prunableLocalRuntimes(
  resources: LocalInstanceResources,
  keep: (string | undefined)[],
): string[] {
  const root = getLocalRuntimesDir(resources);
  if (!existsSync(root)) {
    return [];
  }
  const kept = new Set(keep.filter((dir) => dir !== undefined));
  return readdirSync(root)
    .map((name) => join(root, name))
    .filter((dir) => !kept.has(dir));
}

/** Delete every installed runtime except `keep`. Returns the deleted directories. */
export function pruneLocalRuntimes(
  resources: LocalInstanceResources,
  keep: (string | undefined)[],
): string[] {
  const removed: string[] = [];
  for (const dir of prunableLocalRuntimes(resources, keep)) {
    try {
      rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
    } catch (err) {
      console.warn(`⚠️  Could not delete ${dir}: ${err}`);
    }
  }
  return removed;
}

function cliCommandFor(runtime: LocalRuntime): string[] {
  if (runtime.installDir) {
    return [resolveBunExecutable(), runtimeCliEntry(runtime.installDir)];
  }
  return isCompiledCli()
    ? [process.execPath]
    : [process.execPath, process.argv[1]];
}

/**
 * Stop the assistant, point it at `runtime`, and start it with that
 * runtime's own CLI so the release's lifecycle code (web app, tunnel,
 * service spawns) is what brings it up. Resolves to whether it became ready.
 */
export async function switchLocalRuntime(
  assistantId: string,
  runtime: LocalRuntime,
  previousRuntime: LocalRuntime | undefined,
  entryFields: Partial<AssistantEntry> = {},
): Promise<boolean> {
  const entry = findAssistantByName(assistantId);
  if (!entry?.resources) {
    throw new Error(`Local assistant '${assistantId}' has no resources.`);
  }
  console.log("🛑 Stopping local assistant processes...");
  await stopLocalProcesses(entry.resources);

  saveAssistantEntry({
    ...entry,
    ...entryFields,
    resources: {
      ...entry.resources,
      runtimeVersion: runtime.version,
      runtimeInstallDir: runtime.installDir,
      previousRuntime,
    },
  });

  console.log(`🚀 Starting ${runtime.version ?? "the source tree"}...`);
  const [command, ...args] = cliCommandFor(runtime);
  const wake = spawnSync(command, [...args, "wake", assistantId], {
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  if (wake.error || wake.status !== 0) {
    console.warn(
      `⚠️  vellum wake exited with ${wake.error?.message ?? `code ${wake.status}`}`,
    );
  }
  return waitForReady(entry.localUrl ?? entry.runtimeUrl);
}
