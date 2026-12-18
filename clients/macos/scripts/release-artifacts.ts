/**
 * Turn a packed app into self-update release files.
 *
 *   VELLUM_UPDATE_FEED_URL=<same feed as pack> \
 *   VELLUM_MAC_SIGNING_IDENTITY=<sha1> [VELLUM_MAC_SIGNING_KEYCHAIN=<path>] \
 *     bun scripts/release-artifacts.ts [path/to/App.app]
 *
 * `bun run pack` signs ad hoc, and an ad-hoc app's designated requirement is
 * the hash of that one build, so the next build can never pass Squirrel's
 * update check. This re-signs every signed item in the bundle, innermost
 * first, with one stable identity while keeping each item's identifier,
 * entitlements and hardened-runtime flags. The identity may be self-signed:
 * it is passed by hash, so it doesn't need to be trusted (electron-builder
 * only accepts trusted Apple certificate types, which is why signing happens
 * here instead of in the builder).
 *
 * electron-updater also reads `Contents/Resources/app-update.yml` before every
 * download (for its cache folder name), even when the feed is set in code.
 * electron-builder only writes that file for zip/dmg targets, and pack builds
 * `--dir`, so it is written here, before signing seals the bundle.
 *
 * Writes `dist-release/<Product>-<version>-<arch>-mac.zip` and
 * `dist-release/<environment>-mac.yml`, the files electron-updater's generic
 * provider reads. `.github/workflows/fork-release.yaml` publishes them, or see
 * FORKING.md to publish by hand.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  closeSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { resolveUpdateFeedUrl } from "./private-build-config";

const MACHO_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);
const BUNDLE_EXTENSIONS = new Set([".app", ".framework", ".appex", ".xpc"]);

export function isMachOHeader(header: Buffer): boolean {
  return header.length >= 4 && MACHO_MAGICS.has(header.readUInt32BE(0));
}

/** Innermost first, so each container is sealed after what it contains. */
export function signingOrder(paths: string[]): string[] {
  const depth = (p: string) => p.split(path.sep).length;
  return [...paths].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
}

export function renderUpdateInfo(info: {
  version: string;
  file: string;
  sha512: string;
  size: number;
  releaseDate: string;
}): string {
  return [
    `version: ${info.version}`,
    "files:",
    `  - url: ${info.file}`,
    `    sha512: ${info.sha512}`,
    `    size: ${info.size}`,
    `path: ${info.file}`,
    `sha512: ${info.sha512}`,
    `releaseDate: '${info.releaseDate}'`,
    "",
  ].join("\n");
}

/** Same folder name electron-builder derives (`<name>-updater`). */
export function updaterCacheDirName(productName: string): string {
  return `${productName.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}-updater`;
}

/** `Contents/Resources/app-update.yml` for the generic provider. */
export function renderAppUpdateConfig(info: {
  feedUrl: string;
  productName: string;
}): string {
  return [
    "provider: generic",
    `url: ${info.feedUrl}`,
    `updaterCacheDirName: ${updaterCacheDirName(info.productName)}`,
    "",
  ].join("\n");
}

function readHeader(file: string): Buffer {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(4);
    const n = readSync(fd, buf, 0, 4, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** Mach-O files and nested bundles under `app`, excluding `app` itself. */
function codeCandidates(app: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (BUNDLE_EXTENSIONS.has(path.extname(name))) found.push(full);
        walk(full);
      } else if (st.isFile() && isMachOHeader(readHeader(full))) {
        found.push(full);
      }
    }
  };
  walk(app);
  return found;
}

function isSigned(target: string): boolean {
  try {
    execFileSync("codesign", ["-d", target], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** codesign prints signing details on stderr. */
function signingDetails(target: string): string {
  const result = spawnSync("codesign", ["-dvv", target], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`codesign -dvv failed for ${target}: ${result.stderr}`);
  }
  return result.stderr;
}

function plistValue(app: string, key: string): string {
  return execFileSync(
    "plutil",
    ["-extract", key, "raw", path.join(app, "Contents/Info.plist")],
    { encoding: "utf8" },
  ).trim();
}

function main(): void {
  const identity = process.env.VELLUM_MAC_SIGNING_IDENTITY ?? "";
  if (!/^[0-9A-Fa-f]{40}$/.test(identity)) {
    throw new Error(
      "VELLUM_MAC_SIGNING_IDENTITY must be the SHA-1 hash of a code-signing identity (see FORKING.md).",
    );
  }
  const feedUrl = resolveUpdateFeedUrl(process.env.VELLUM_UPDATE_FEED_URL);
  if (!feedUrl) {
    throw new Error(
      "VELLUM_UPDATE_FEED_URL must be set to the feed the app was packed with.",
    );
  }
  const keychain = process.env.VELLUM_MAC_SIGNING_KEYCHAIN;
  const environment = process.env.VELLUM_ENVIRONMENT || "production";
  const root = path.resolve(import.meta.dir, "..");
  const app = path.resolve(
    process.argv[2] ??
      (() => {
        const dir = path.join(root, "dist-private/mac-arm64");
        const apps = readdirSync(dir).filter((n) => n.endsWith(".app"));
        if (apps.length !== 1) throw new Error(`expected one .app in ${dir}`);
        return path.join(dir, apps[0]!);
      })(),
  );
  if (!statSync(app).isDirectory() || !app.endsWith(".app")) {
    throw new Error(`not an app bundle: ${app}`);
  }

  const product = path.basename(app, ".app");
  const asar = readFileSync(path.join(app, "Contents/Resources/app.asar"));
  if (!asar.includes(Buffer.from(JSON.stringify(feedUrl)))) {
    throw new Error(
      `${app} was not packed with VELLUM_UPDATE_FEED_URL=${feedUrl}; rerun pack with it.`,
    );
  }
  writeFileSync(
    path.join(app, "Contents/Resources/app-update.yml"),
    renderAppUpdateConfig({ feedUrl, productName: product }),
  );

  const sign = (target: string) =>
    execFileSync(
      "codesign",
      [
        "--force",
        "--sign",
        identity,
        ...(keychain ? ["--keychain", keychain] : []),
        "--preserve-metadata=identifier,entitlements,flags,runtime",
        "--timestamp=none",
        target,
      ],
      { stdio: "inherit" },
    );

  const nested = signingOrder(codeCandidates(app).filter(isSigned));
  for (const target of nested) sign(target);
  sign(app);

  execFileSync("codesign", ["--verify", "--deep", "--strict", app], {
    stdio: "inherit",
  });
  const leaf = `certificate leaf = H"${identity.toLowerCase()}"`;
  const requirement = execFileSync("codesign", ["-d", "-r-", app], {
    encoding: "utf8",
  });
  if (!requirement.includes(leaf)) {
    throw new Error(
      `designated requirement does not pin the identity: ${requirement}`,
    );
  }
  for (const target of [...nested, app]) {
    if (/Signature=adhoc/.test(signingDetails(target))) {
      throw new Error(`still ad hoc after signing: ${target}`);
    }
  }

  const version = plistValue(app, "CFBundleShortVersionString");
  const arch = execFileSync(
    "lipo",
    [
      "-archs",
      path.join(app, "Contents/MacOS", plistValue(app, "CFBundleExecutable")),
    ],
    { encoding: "utf8" },
  ).trim();
  if (arch.includes(" "))
    throw new Error(`expected one architecture, got ${arch}`);

  const out = path.join(root, "dist-release");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const file = `${product.replace(/\s+/g, "-")}-${version}-${arch}-mac.zip`;
  const zip = path.join(out, file);
  execFileSync(
    "ditto",
    ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip],
    { stdio: "inherit" },
  );
  const bytes = readFileSync(zip);
  const manifest = path.join(out, `${environment}-mac.yml`);
  writeFileSync(
    manifest,
    renderUpdateInfo({
      version,
      file,
      sha512: createHash("sha512").update(bytes).digest("base64"),
      size: bytes.length,
      releaseDate: new Date().toISOString(),
    }),
  );
  console.log(`signed ${nested.length + 1} items with ${identity}`);
  console.log(`wrote ${zip}\nwrote ${manifest}`);
}

if (import.meta.main) main();
