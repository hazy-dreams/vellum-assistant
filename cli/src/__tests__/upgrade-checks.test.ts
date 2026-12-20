import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AssistantEntry } from "../lib/assistant-config.js";
import * as assistantClient from "../lib/assistant-client.js";
import * as loopbackFetch from "../lib/loopback-fetch.js";

const realAssistantClient = { ...assistantClient };
const realLoopbackFetch = { ...loopbackFetch };

/** URLs that answer 200; everything else answers 404. */
let serving: Set<string>;
let fetched: string[];
/** Ready channels per readiness call, in order; the last one repeats. */
let readinessAnswers: Array<string[] | "error">;
/** Channels whose own configuration passes but whose provider check fails. */
let failingRemotely: Set<string>;

mock.module("../lib/loopback-fetch.js", () => ({
  ...realLoopbackFetch,
  loopbackSafeFetch: async (url: string) => {
    fetched.push(url);
    return new Response(null, { status: serving.has(url) ? 200 : 404 });
  },
}));

mock.module("../lib/assistant-client.js", () => ({
  ...realAssistantClient,
  AssistantClient: class {
    async get(path: string, opts?: { query?: Record<string, string> }) {
      expect(path).toBe("/channels/readiness");
      const remote = opts?.query?.includeRemote === "true";
      const answer =
        readinessAnswers.length > 1
          ? readinessAnswers.shift()!
          : readinessAnswers[0]!;
      if (answer === "error") {
        return new Response(null, { status: 503 });
      }
      return Response.json({
        snapshots: [
          ...answer.map((channel) => ({
            channel,
            ready: !(remote && failingRemotely.has(channel)),
          })),
          { channel: "telegram", ready: false },
        ],
      });
    }
  },
}));

const { captureUpgradeBaseline, findUpgradeRegressions } =
  await import("../lib/upgrade-checks.js");

const PROXY = "http://127.0.0.1:7840";
const TUNNEL = "https://mini.example.ts.net";
const ASSETS = [
  "/assistant/assets/app-NEW.js",
  "/assistant/assets/app-NEW.css",
];

let instanceDir: string;
let webDistDir: string;

function entry(fields: Partial<AssistantEntry> = {}): AssistantEntry {
  return {
    assistantId: "local-assistant",
    runtimeUrl: "http://127.0.0.1:7830",
    cloud: "local",
    resources: { instanceDir } as AssistantEntry["resources"],
    ...fields,
  } as AssistantEntry;
}

function setUpIngress(
  ingress: { includeWebApp?: boolean; tunnel?: string; enabled?: boolean } = {},
): void {
  const workspace = join(instanceDir, ".vellum", "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(
    join(workspace, "config.json"),
    JSON.stringify({
      ingress: {
        enabled: ingress.enabled ?? true,
        ...(ingress.tunnel ? { publicBaseUrl: ingress.tunnel } : {}),
        nginx: {
          listenPort: 7840,
          includeWebApp: ingress.includeWebApp ?? true,
        },
      },
    }),
  );
}

function serveNewBuild(origin: string): void {
  for (const asset of ASSETS) {
    serving.add(`${origin}${asset}`);
  }
}

beforeEach(() => {
  instanceDir = mkdtempSync(join(tmpdir(), "vellum-upgrade-checks-test-"));
  webDistDir = join(instanceDir, "dist");
  mkdirSync(webDistDir);
  writeFileSync(
    join(webDistDir, "index.html"),
    `<link href="/assistant/favicon.svg"><script src="${ASSETS[0]}"></script><link href="${ASSETS[1]}">`,
  );
  serving = new Set();
  fetched = [];
  readinessAnswers = [[]];
  failingRemotely = new Set();
});

afterEach(() => {
  rmSync(instanceDir, { recursive: true, force: true });
});

afterAll(() => {
  mock.module("../lib/loopback-fetch.js", () => realLoopbackFetch);
  mock.module("../lib/assistant-client.js", () => realAssistantClient);
});

describe("upgrade checks", () => {
  test("an install with nothing set up checks nothing after the switch", async () => {
    const baseline = await captureUpgradeBaseline(entry());

    expect(baseline).toEqual({ webOrigins: [], readyChannels: [] });
    fetched = [];
    expect(
      await findUpgradeRegressions(entry(), baseline, webDistDir, 0),
    ).toEqual([]);
    expect(fetched).toEqual([]);
  });

  test("records the proxy, the tunnel and the ready channels that work before the switch", async () => {
    setUpIngress({ tunnel: `${TUNNEL}/` });
    serving.add(`${PROXY}/assistant/`);
    serving.add(`${TUNNEL}/assistant/`);
    readinessAnswers = [["imessage"]];

    const baseline = await captureUpgradeBaseline(entry());

    expect(baseline).toEqual({
      webOrigins: [PROXY, TUNNEL],
      readyChannels: ["imessage"],
    });
  });

  test("a feature already broken before the switch is never checked", async () => {
    setUpIngress({ tunnel: TUNNEL });
    readinessAnswers = ["error"];

    const baseline = await captureUpgradeBaseline(entry());

    expect(baseline).toEqual({ webOrigins: [], readyChannels: [] });
  });

  test("a channel that only looks ready without its provider check is never checked", async () => {
    readinessAnswers = [["imessage", "slack"]];
    failingRemotely = new Set(["slack"]);

    const baseline = await captureUpgradeBaseline(entry());

    expect(baseline.readyChannels).toEqual(["imessage"]);
  });

  test("a provider failing after the switch is not a regression", async () => {
    readinessAnswers = [["slack"]];
    const baseline = await captureUpgradeBaseline(entry());
    failingRemotely = new Set(["slack"]);

    expect(baseline.readyChannels).toEqual(["slack"]);
    expect(
      await findUpgradeRegressions(entry(), baseline, webDistDir, 0),
    ).toEqual([]);
  });

  test("a webhooks-only proxy is not a web app to check", async () => {
    setUpIngress({ includeWebApp: false });
    serving.add(`${PROXY}/assistant/`);

    expect((await captureUpgradeBaseline(entry())).webOrigins).toEqual([]);
  });

  test("a disabled tunnel is not checked even with its address saved", async () => {
    setUpIngress({ includeWebApp: false, enabled: false, tunnel: TUNNEL });
    serving.add(`${TUNNEL}/assistant/`);

    expect((await captureUpgradeBaseline(entry())).webOrigins).toEqual([]);
  });

  test("passes once every origin serves every file of the new build and every channel is ready", async () => {
    serveNewBuild(PROXY);
    serveNewBuild(TUNNEL);
    readinessAnswers = [["imessage", "slack"]];

    const regressions = await findUpgradeRegressions(
      entry(),
      { webOrigins: [PROXY, TUNNEL], readyChannels: ["imessage"] },
      webDistDir,
      0,
    );

    expect(regressions).toEqual([]);
    expect(fetched).not.toContain(`${PROXY}/assistant/favicon.svg`);
  });

  test("names an origin still serving the old build and a channel that stopped", async () => {
    serving.add(`${PROXY}${ASSETS[0]}`);
    serveNewBuild(TUNNEL);
    readinessAnswers = [[]];

    const regressions = await findUpgradeRegressions(
      entry(),
      { webOrigins: [PROXY, TUNNEL], readyChannels: ["imessage"] },
      webDistDir,
      0,
    );

    expect(regressions).toEqual([
      `the web app at ${PROXY}`,
      "the imessage channel",
    ]);
  });

  test("keeps trying while a channel comes back after the restart", async () => {
    readinessAnswers = [[], ["imessage"]];

    const regressions = await findUpgradeRegressions(
      entry(),
      { webOrigins: [], readyChannels: ["imessage"] },
      webDistDir,
      5_000,
    );

    expect(regressions).toEqual([]);
  });
});
