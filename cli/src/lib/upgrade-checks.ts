/**
 * What a local upgrade must not break: the web app through the local proxy
 * and the tunnel, and every channel that was ready. Each is measured before
 * the switch and only checked after it if it worked before, so a feature that
 * is off or already broken never fails an upgrade.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { AssistantClient } from "./assistant-client.js";
import type { AssistantEntry } from "./assistant-config.js";
import { loadRawConfig, webIngressUrl } from "./ingress-config.js";
import { loopbackSafeFetch } from "./loopback-fetch.js";
import { readIngressState } from "./nginx-ingress.js";

const AFTER_SWITCH_TIMEOUT_MS = 120_000;
const RETRY_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 5_000;
/** Leaves room for the assistant's own calls to each channel's provider. */
const PROVIDER_CHECK_TIMEOUT_MS = 30_000;

export interface UpgradeBaseline {
  /** Origins that served the web app before the switch. */
  webOrigins: string[];
  /** Channels confirmed ready before the switch, provider checks included. */
  readyChannels: string[];
}

const ReadinessResponseSchema = z.object({
  snapshots: z.array(z.object({ channel: z.string(), ready: z.boolean() })),
});

async function answers(url: string): Promise<boolean> {
  try {
    const response = await loopbackSafeFetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

async function readyChannels(
  assistantId: string,
  { includeRemote }: { includeRemote: boolean },
): Promise<string[] | null> {
  try {
    const response = await new AssistantClient({ assistantId }).get(
      "/channels/readiness",
      {
        query: { includeRemote: String(includeRemote) },
        timeout: includeRemote ? PROVIDER_CHECK_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
      },
    );
    if (!response.ok) {
      return null;
    }
    const parsed = ReadinessResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      return null;
    }
    return parsed.data.snapshots.filter((s) => s.ready).map((s) => s.channel);
  } catch {
    return null;
  }
}

function webAppCandidates(entry: AssistantEntry): string[] {
  const instanceDir = entry.resources?.instanceDir;
  if (!instanceDir) {
    return [];
  }
  const workspaceDir = join(instanceDir, ".vellum", "workspace");
  const proxy = readIngressState(workspaceDir);
  const tunnel = webIngressUrl(loadRawConfig(workspaceDir));
  return [
    ...(proxy?.includeWebApp ? [`http://127.0.0.1:${proxy.listenPort}`] : []),
    ...(tunnel ? [tunnel.replace(/\/+$/, "")] : []),
  ];
}

/** Every script and stylesheet the built web app's page loads. */
function webAppAssets(webDistDir: string): string[] {
  const html = readFileSync(join(webDistDir, "index.html"), "utf8");
  return [...html.matchAll(/(?:src|href)="(\/assistant\/assets\/[^"]+)"/g)].map(
    (match) => match[1]!,
  );
}

export async function captureUpgradeBaseline(
  entry: AssistantEntry,
): Promise<UpgradeBaseline> {
  const candidates = webAppCandidates(entry);
  const serving = await Promise.all(
    candidates.map((origin) => answers(`${origin}/assistant/`)),
  );
  return {
    webOrigins: candidates.filter((_, i) => serving[i]),
    readyChannels:
      (await readyChannels(entry.assistantId, { includeRemote: true })) ?? [],
  };
}

/**
 * Wait for everything in `baseline` to work again on the new release, and
 * name what still does not when time runs out. Empty means nothing regressed.
 * Provider checks are left out, so an outage elsewhere never undoes an upgrade.
 */
export async function findUpgradeRegressions(
  entry: AssistantEntry,
  baseline: UpgradeBaseline,
  webDistDir: string,
  timeoutMs = AFTER_SWITCH_TIMEOUT_MS,
): Promise<string[]> {
  const assets = baseline.webOrigins.length ? webAppAssets(webDistDir) : [];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const regressions: string[] = [];
    for (const origin of baseline.webOrigins) {
      const served = await Promise.all(
        assets.map((asset) => answers(`${origin}${asset}`)),
      );
      if (!served.every(Boolean)) {
        regressions.push(`the web app at ${origin}`);
      }
    }
    if (baseline.readyChannels.length) {
      const ready = new Set(
        (await readyChannels(entry.assistantId, { includeRemote: false })) ??
          [],
      );
      for (const channel of baseline.readyChannels) {
        if (!ready.has(channel)) {
          regressions.push(`the ${channel} channel`);
        }
      }
    }
    if (regressions.length === 0 || Date.now() >= deadline) {
      return regressions;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_INTERVAL_MS));
  }
}
