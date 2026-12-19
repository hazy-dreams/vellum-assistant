import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { nextVersion, publishRelease, repoFromRemote } from "./release";

const ZIP = "Vellum-1.0.5-arm64-mac.zip";
const MANIFEST = "production-mac.yml";
const REQUESTS: Record<string, z.ZodType> = {
  POST: z.strictObject({
    tag_name: z.literal("v1.0.5"),
    target_commitish: z.literal("abc123"),
    name: z.literal("Vellum 1.0.5"),
    generate_release_notes: z.literal(true),
    draft: z.literal(true),
  }),
  PATCH: z.strictObject({
    draft: z.literal(false),
    make_latest: z.literal("true"),
  }),
};
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

/** A local stand-in for the GitHub endpoints a publish touches. */
function fakeGitHub(options: {
  failUploadOf?: string;
  servedManifest?: string;
}) {
  const calls: string[] = [];
  const uploads = new Map<string, string>();
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const release = {
        tag_name: "v1.0.5",
        url: `${url.origin}/releases/1`,
        html_url: "https://example.com/v1.0.5",
        upload_url: `${url.origin}/upload{?name,label}`,
      };
      if (url.pathname === "/upload") {
        const name = url.searchParams.get("name") ?? "";
        calls.push(`upload ${name}`);
        if (name === options.failUploadOf) {
          return new Response("broken", { status: 502 });
        }
        uploads.set(name, await request.text());
        return Response.json({ state: "uploaded" }, { status: 201 });
      }
      if (url.pathname.startsWith("/feed/")) {
        return new Response(
          options.servedManifest ?? uploads.get(url.pathname.slice(6)),
        );
      }
      calls.push(`${request.method} ${url.pathname}`);
      if (request.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      const body = REQUESTS[request.method]?.safeParse(await request.json());
      return body?.success
        ? Response.json(release)
        : new Response(body?.error.message, { status: 422 });
    },
  });
  const dir = mkdtempSync(path.join(tmpdir(), "release-test-"));
  writeFileSync(path.join(dir, ZIP), "zip bytes");
  writeFileSync(path.join(dir, MANIFEST), "version: 1.0.5\n");
  cleanups.push(() => {
    server.stop(true);
    rmSync(dir, { recursive: true });
  });
  const api = `http://localhost:${server.port}`;
  return {
    calls,
    uploads,
    publish: () =>
      publishRelease({
        api,
        feedUrl: `${api}/feed/`,
        version: "1.0.5",
        head: "abc123",
        dir,
      }),
  };
}

describe("release", () => {
  test("bumps the patch number of the latest release", () => {
    expect(nextVersion(undefined)).toBe("1.0.0");
    expect(nextVersion("v1.0.9")).toBe("1.0.10");
    expect(() => nextVersion("v1.0.9-beta")).toThrow("not vX.Y.Z");
  });

  test("reads the repository from https and ssh remotes", () => {
    for (const remote of [
      "https://github.com/alice/app.git",
      "https://github.com/alice/app",
      "git@github.com:alice/app.git",
      "ssh://git@github.com/alice/app.git",
    ]) {
      expect(repoFromRemote(remote)).toBe("alice/app");
    }
    expect(() => repoFromRemote("https://example.com/alice/app")).toThrow();
  });

  test("publishes only after both files are attached", async () => {
    const github = fakeGitHub({});
    expect(await github.publish()).toBe("https://example.com/v1.0.5");
    expect(github.calls[0]).toBe("POST /releases");
    expect(github.calls.slice(1, 3).sort()).toEqual([
      `upload ${ZIP}`,
      `upload ${MANIFEST}`,
    ]);
    expect(github.calls.slice(3)).toEqual(["PATCH /releases/1"]);
    expect(github.uploads.get(ZIP)).toBe("zip bytes");
  });

  test("deletes the draft and never publishes when an upload fails", async () => {
    const github = fakeGitHub({ failUploadOf: MANIFEST });
    await expect(github.publish()).rejects.toThrow("502");
    expect(github.calls).not.toContain("PATCH /releases/1");
    expect(github.calls.at(-1)).toBe("DELETE /releases/1");
  });

  test("fails when installed apps would read another manifest", async () => {
    const github = fakeGitHub({ servedManifest: "version: 1.0.4\n" });
    await expect(github.publish()).rejects.toThrow("doesn't serve");
  });
});
