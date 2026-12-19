/**
 * Build and sign the next release of this fork, and publish it on request.
 *
 *   bun scripts/release.ts             # build and sign into dist-release
 *   bun scripts/release.ts --publish   # then make it the latest GitHub release
 *
 * The version is the latest release's with the patch number bumped, and the
 * repository is the `origin` remote. Signs with the identity from
 * create-signing-identity.sh. Builds in a temporary checkout, because native
 * binaries embed the path they were compiled in. `--publish` needs GH_TOKEN, or a proxy that
 * authenticates GitHub requests.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

const CommitSchema = z.object({ sha: z.string() });
const RepoSchema = z.object({ default_branch: z.string() });
const ReleaseSchema = z.object({
  tag_name: z.string(),
  url: z.string(),
  html_url: z.string(),
  upload_url: z.string(),
});

export function repoFromRemote(remote: string): string {
  const repo = remote
    .trim()
    .match(/github\.com[/:]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/)?.[1];
  if (!repo) {
    throw new Error(`origin is not a GitHub repository: ${remote}`);
  }
  return repo;
}

export function nextVersion(latestTag: string | undefined): string {
  if (!latestTag) {
    return "1.0.0";
  }
  const parts = latestTag.match(/^v(\d+)\.(\d+)\.(\d+)$/);
  if (!parts) {
    throw new Error(`latest release ${latestTag} is not vX.Y.Z`);
  }
  return `${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}`;
}

async function github(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/vnd.github+json");
  if (process.env.GH_TOKEN) {
    headers.set("Authorization", `Bearer ${process.env.GH_TOKEN}`);
  }
  return fetch(url, { ...init, headers });
}

async function read<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) {
    throw new Error(
      `GitHub returned ${response.status} for ${response.url}: ${await response.text()}`,
    );
  }
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error(
      `unexpected GitHub response from ${response.url}: ${parsed.error.message}`,
    );
  }
  return parsed.data;
}

/** Publishes only once every file is attached: installed apps read the latest release. */
export async function publishRelease(options: {
  api: string;
  feedUrl: string;
  version: string;
  head: string;
  dir: string;
}): Promise<string> {
  const files = readdirSync(options.dir);
  const manifest = files.find((name) => name.endsWith("-mac.yml"));
  if (files.length !== 2 || !manifest) {
    throw new Error(`expected a zip and a manifest in ${options.dir}`);
  }
  const draft = await read(
    await github(`${options.api}/releases`, {
      method: "POST",
      body: JSON.stringify({
        tag_name: `v${options.version}`,
        target_commitish: options.head,
        name: `Vellum ${options.version}`,
        generate_release_notes: true,
        draft: true,
      }),
    }),
    ReleaseSchema,
  );
  try {
    for (const name of files) {
      const upload = draft.upload_url.replace(/\{.*$/, "");
      await read(
        await github(`${upload}?name=${encodeURIComponent(name)}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: readFileSync(path.join(options.dir, name)),
        }),
        z.object({ state: z.literal("uploaded") }),
      );
    }
  } catch (error) {
    await github(draft.url, { method: "DELETE" });
    throw error;
  }
  const release = await read(
    await github(draft.url, {
      method: "PATCH",
      body: JSON.stringify({ draft: false, make_latest: "true" }),
    }),
    ReleaseSchema,
  );
  const served = await fetch(`${options.feedUrl}${manifest}`);
  const expected = readFileSync(path.join(options.dir, manifest), "utf8");
  if (!served.ok || (await served.text()) !== expected) {
    throw new Error(
      `${release.html_url} is published, but ${options.feedUrl}${manifest} doesn't serve its manifest`,
    );
  }
  return release.html_url;
}

function unlockSigningIdentity(): { identity: string; keychain: string } {
  const keychain = path.join(
    homedir(),
    "Library/Keychains/vellum-signing.keychain-db",
  );
  const security = (...args: string[]) =>
    execFileSync("security", args, { encoding: "utf8" }).trim();
  const password = security(
    "find-generic-password",
    "-s",
    "vellum-signing-keychain",
    "-w",
  );
  security("unlock-keychain", "-p", password, keychain);
  const identities = new Set(
    security("find-identity", keychain).match(/\b[0-9A-F]{40}\b/g),
  );
  const [identity] = identities;
  if (!identity || identities.size !== 1) {
    throw new Error(`expected one signing identity in ${keychain}`);
  }
  return { identity, keychain };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const publish = args.includes("--publish");
  if (args.some((arg) => arg !== "--publish")) {
    throw new Error("usage: bun scripts/release.ts [--publish]");
  }
  const app = path.resolve(import.meta.dir, "..");
  const root = path.resolve(app, "../..");
  const git = (...gitArgs: string[]) =>
    execFileSync("git", gitArgs, { cwd: root, encoding: "utf8" }).trim();
  if (git("status", "--porcelain")) {
    throw new Error("commit or remove local changes first");
  }
  const head = git("rev-parse", "HEAD");
  const repo = repoFromRemote(git("remote", "get-url", "origin"));
  const api = `https://api.github.com/repos/${repo}`;

  const latestResponse = await github(`${api}/releases/latest`);
  const latest =
    latestResponse.status === 404
      ? undefined
      : (await read(latestResponse, ReleaseSchema)).tag_name;
  const commitOf = async (ref: string) =>
    (await read(await github(`${api}/commits/${ref}`), CommitSchema)).sha;
  if (latest && (await commitOf(latest)) === head) {
    console.log(`${latest} is already this commit; nothing to release.`);
    return;
  }
  if (publish) {
    const branch = (await read(await github(api), RepoSchema)).default_branch;
    if ((await commitOf(branch)) !== head) {
      throw new Error(`check out the current ${branch} of ${repo} to publish`);
    }
  }

  const version = nextVersion(latest);
  const feedUrl = `https://github.com/${repo}/releases/latest/download/`;
  const { identity, keychain } = unlockSigningIdentity();
  console.log(`Building ${version} from ${head} (latest: ${latest ?? "none"})`);
  const bun = (cwd: string, ...bunArgs: string[]) =>
    execFileSync(process.execPath, bunArgs, {
      cwd,
      stdio: "inherit",
      env: {
        ...process.env,
        VELLUM_ENVIRONMENT: "production",
        VELLUM_PRIVATE_CLI_ENTRY: "bundled",
        VELLUM_APP_VERSION: version,
        VELLUM_UPDATE_FEED_URL: feedUrl,
        VELLUM_MAC_SIGNING_IDENTITY: identity,
        VELLUM_MAC_SIGNING_KEYCHAIN: keychain,
      },
    });
  const dir = path.join(app, "dist-release");
  const checkout = realpathSync(
    mkdtempSync(path.join(tmpdir(), "vellum-release-")),
  );
  git("worktree", "add", "--detach", checkout, head);
  try {
    const packages = ["macos", "web", "cli", "assistant"];
    bun(
      checkout,
      "install",
      "--frozen-lockfile",
      ...packages.map((name) => `--filter=@vellumai/${name}`),
    );
    const checkoutApp = path.join(checkout, "clients/macos");
    bun(checkoutApp, "run", "pack");
    bun(checkoutApp, "scripts/release-artifacts.ts");
    rmSync(dir, { recursive: true, force: true });
    cpSync(path.join(checkoutApp, "dist-release"), dir, { recursive: true });
  } finally {
    git("worktree", "remove", "--force", checkout);
  }

  if (!publish) {
    console.log(`Built ${version} in ${dir}; not published.`);
    return;
  }
  const url = await publishRelease({ api, feedUrl, version, head, dir });
  console.log(`Published ${url}`);
}

if (import.meta.main) {
  await main();
}
