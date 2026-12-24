import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export type BunWindowsArch = "x64" | "arm64";

interface BunReleasePin {
  readonly zip: string;
  readonly exe: string;
}

/**
 * sha256 of the Bun release zip (from the release SHASUMS256.txt) and of the
 * bun.exe inside it, per version and architecture. Bump alongside
 * `.tool-versions`.
 */
export const BUN_RELEASE_PINS: Readonly<
  Record<string, Readonly<Record<BunWindowsArch, BunReleasePin>>>
> = {
  "1.4.5": {
    x64: {
      zip: "815ab45ec7f549abf87e6869584b506eab088e24225683957b7e150b47d6de30",
      exe: "e06ad0864463c68892ae71a2a64af7eae1585cac5dd9b80bc042f45605587cb1",
    },
    arm64: {
      zip: "41f57d49c3c6811888d9633c569e40b4eb1f7e92b5e5336e3abd3af03187d77a",
      exe: "8bd7f9210f9d58cc21f398d1478e53b2ff919a0c8fc935b5086f3f64667cec6d",
    },
  },
};

const releaseAssetName = (arch: BunWindowsArch): string =>
  `bun-windows-${arch === "arm64" ? "aarch64" : "x64"}`;

export const bunReleaseUrl = (version: string, arch: BunWindowsArch): string =>
  `https://github.com/oven-sh/bun/releases/download/bun-v${version}/${releaseAssetName(arch)}.zip`;

export const sha256File = (filePath: string): string =>
  createHash("sha256").update(readFileSync(filePath)).digest("hex");

export const resolveBunReleasePin = (
  version: string,
  arch: BunWindowsArch,
): BunReleasePin => {
  const pin = BUN_RELEASE_PINS[version]?.[arch];
  if (!pin) {
    throw new Error(
      `No sha256 pin for Bun ${version} (${arch}); add it to scripts/bun-release.ts.`,
    );
  }
  return pin;
};

/**
 * Copy a verified bun.exe to `destination`. The host binary is used when its
 * sha256 matches the pin; otherwise the pinned release zip is downloaded,
 * verified, and extracted with the built-in tar.exe.
 */
export const installPinnedBun = async ({
  arch,
  cacheDir,
  destination,
  hostExecutable,
  version,
}: {
  arch: BunWindowsArch;
  cacheDir: string;
  destination: string;
  hostExecutable: string;
  version: string;
}): Promise<"host" | "downloaded"> => {
  const pin = resolveBunReleasePin(version, arch);
  if (sha256File(hostExecutable) === pin.exe) {
    copyFileSync(hostExecutable, destination);
    return "host";
  }

  const url = bunReleaseUrl(version, arch);
  console.log(`Host bun.exe does not match the pin, downloading ${url}`);
  const extractDir = path.join(cacheDir, `bun-${version}-${arch}`);
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  const zipPath = path.join(extractDir, "bun.zip");

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  }
  await Bun.write(zipPath, await response.arrayBuffer());
  const zipHash = sha256File(zipPath);
  if (zipHash !== pin.zip) {
    throw new Error(
      `Bun ${version} (${arch}) zip sha256 mismatch: expected ${pin.zip}, got ${zipHash}.`,
    );
  }

  const extracted = spawnSync("tar", ["-xf", zipPath, "-C", extractDir], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (extracted.status !== 0) {
    throw new Error(`Failed to extract ${zipPath} (exit ${extracted.status}).`);
  }
  const extractedExe = path.join(extractDir, releaseAssetName(arch), "bun.exe");
  const exeHash = sha256File(extractedExe);
  if (exeHash !== pin.exe) {
    throw new Error(
      `Bun ${version} (${arch}) bun.exe sha256 mismatch: expected ${pin.exe}, got ${exeHash}.`,
    );
  }
  copyFileSync(extractedExe, destination);
  return "downloaded";
};
