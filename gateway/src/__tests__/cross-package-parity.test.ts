import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import {
  ADMISSION_POLICY_EXEMPT_CHANNELS,
  ADMISSION_POLICY_HIDDEN_CHANNELS,
} from "@vellumai/gateway-client";

import { EXEMPT_CHANNEL_TYPES } from "../db/admission-policy-store.js";

/**
 * Tables that are copied between packages because the packages cannot import
 * each other. A change to one copy must reach the others.
 */

const REPO_ROOT = join(import.meta.dir, "../../..");

function read(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf-8");
}

function stringSet(source: string, name: string): string[] {
  const body = source.match(
    new RegExp(`const ${name} = new Set<string>\\(\\[([^\\]]*)\\]`),
  )?.[1];
  if (body === undefined) {
    throw new Error(`${name} not found`);
  }
  return [...body.matchAll(/"([^"]+)"/g)].map((match) => match[1]!).sort();
}

function broadProfiles(path: string): Record<string, boolean> {
  const body = read(path).match(
    /const BROAD_SCOPE_PROFILES[^=]*= \{([\s\S]*?)\n\};/,
  )?.[1];
  if (body === undefined) {
    throw new Error(`BROAD_SCOPE_PROFILES not found in ${path}`);
  }
  return Object.fromEntries(
    [...body.matchAll(/^\s*(\w+): (true|false),$/gm)].map((match) => [
      match[1]!,
      match[2] === "true",
    ]),
  );
}

/** Shipped without a flat `/v1` route. Do not add to this list. */
const SCOPED_ONLY_ROUTES = [
  "DELETE /v1/live-activity/tokens/*",
  "DELETE /v1/push-tokens/*",
  "GET /v1/integrations/status",
  "POST /v1/live-activity/tokens",
  "POST /v1/push-tokens",
];

/** `METHOD /v1/path`, with every ID segment written as `*`. */
function controlPlaneRoutes(): { flat: Set<string>; scoped: Set<string> } {
  const flat = new Set<string>();
  const scoped = new Set<string>();
  for (const match of read("gateway/src/index.ts").matchAll(
    /path:\s*(?:"([^"]+)"|\/\^(.+?)\/)\s*,(?=([\s\S]{0,260}))/g,
  )) {
    const path = (match[1] ?? match[2]!.replaceAll("\\/", "/"))
      .replace(/\$$/, "")
      .replace(/\/\??$/, "")
      .replace(/\(\[\^\/\]\+\)|\[\^\/\]\+/g, "*");
    const method = match[3]!.match(/method:\s*"([^"]+)"/)?.[1] ?? "ANY";
    if (path.startsWith("/v1/assistants/*")) {
      scoped.add(`${method} ${path.replace("/v1/assistants/*", "/v1")}`);
    } else {
      flat.add(`${method} ${path}`);
    }
  }
  return { flat, scoped };
}

describe("cross-package parity", () => {
  test("exempt and hidden channel lists match in every copy", () => {
    const web = read("clients/web/src/lib/channel-admission-policy/types.ts");
    const exempt = [...ADMISSION_POLICY_EXEMPT_CHANNELS].sort();
    expect(exempt.length).toBeGreaterThan(0);
    expect([...EXEMPT_CHANNEL_TYPES].sort()).toEqual(exempt);
    expect(stringSet(web, "INTERNAL_CHANNELS")).toEqual(exempt);
    expect(stringSet(web, "HIDDEN_CHANNELS")).toEqual(
      [...ADMISSION_POLICY_HIDDEN_CHANNELS].sort(),
    );
  });

  test("gateway and daemon agree on which scope profiles are narrow", () => {
    const gateway = broadProfiles("gateway/src/auth/scopes.ts");
    expect(Object.keys(gateway).length).toBeGreaterThan(0);
    expect(gateway).toEqual(
      broadProfiles("assistant/src/runtime/auth/scopes.ts"),
    );
  });

  test("every assistant-scoped route also has a flat route", () => {
    const { flat, scoped } = controlPlaneRoutes();
    expect(scoped.size).toBeGreaterThan(0);
    const missing = [...scoped].filter((route) => !flat.has(route)).sort();
    expect(missing, "Register control-plane routes both ways").toEqual(
      SCOPED_ONLY_ROUTES,
    );
  });
});
