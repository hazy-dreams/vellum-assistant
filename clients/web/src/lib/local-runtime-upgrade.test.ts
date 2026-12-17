import { afterEach, describe, expect, mock, test } from "bun:test";

import {
  fetchLatestRuntimeReleaseTag,
  RUNTIME_RELEASES_REPO,
} from "@/lib/local-runtime-upgrade";

const realFetch = globalThis.fetch;

function respondWith(status: number, body: unknown) {
  const fetchMock = mock(
    async (_url: string) => new Response(JSON.stringify(body), { status }),
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("fetchLatestRuntimeReleaseTag", () => {
  test("returns the tag of the releases repository's latest release", async () => {
    const fetchMock = respondWith(200, { tag_name: "v1.2.0" });

    expect(await fetchLatestRuntimeReleaseTag()).toBe("v1.2.0");
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://api.github.com/repos/${RUNTIME_RELEASES_REPO}/releases/latest`,
    );
  });

  test("returns null when the repository has no release", async () => {
    respondWith(404, { message: "Not Found" });

    expect(await fetchLatestRuntimeReleaseTag()).toBeNull();
  });

  test("fails on other errors so the query can retry", async () => {
    respondWith(403, { message: "rate limited" });

    await expect(fetchLatestRuntimeReleaseTag()).rejects.toThrow("HTTP 403");
  });

  test("fails on a release without a tag instead of reporting no release", async () => {
    respondWith(200, { name: "v1.2.0" });

    await expect(fetchLatestRuntimeReleaseTag()).rejects.toThrow("no tag");
  });
});
