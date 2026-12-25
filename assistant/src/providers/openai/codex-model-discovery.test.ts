import { describe, expect, mock, test } from "bun:test";

import { createChatgptModelDiscovery } from "./codex-model-discovery.js";

const CATALOG = {
  models: [
    { slug: "gpt-new", display_name: "GPT New", visibility: "list" },
    { slug: "gpt-reserve", display_name: "Reserve", visibility: "hide" },
    { slug: "openai/gpt-new", display_name: "Encoded", visibility: "list" },
    { slug: "gpt-new", display_name: "Duplicate", visibility: "list" },
  ],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function fakeNetwork({
  release = (): Response => json({ version: "1.2.3" }),
  catalog = (): Response => json(CATALOG),
}: {
  release?: () => Response;
  catalog?: () => Response;
} = {}) {
  const urls: URL[] = [];
  const headers: Record<string, string>[] = [];
  const fetchJson = mock(async (url: URL, init: RequestInit) => {
    urls.push(url);
    headers.push(init.headers as Record<string, string>);
    return url.hostname === "registry.npmjs.org" ? release() : catalog();
  });
  return { fetchJson, urls, headers };
}

const catalogUrls = (urls: URL[]) =>
  urls.filter((url) => url.hostname === "chatgpt.com");

describe("createChatgptModelDiscovery", () => {
  test("lists visible bare models as the latest Codex release", async () => {
    const network = fakeNetwork();
    const discover = createChatgptModelDiscovery({
      fetchJson: network.fetchJson,
      now: () => 0,
    });

    const result = await discover("token-a");

    expect(result).toEqual({
      ok: true,
      models: [{ provider: "chatgpt", id: "gpt-new", displayName: "GPT New" }],
      fetchedAt: new Date(0).toISOString(),
    });
    const [catalogUrl] = catalogUrls(network.urls);
    expect(catalogUrl?.toString()).toBe(
      "https://chatgpt.com/backend-api/codex/models?client_version=1.2.3",
    );
    expect(network.headers.at(-1)?.Authorization).toBe("Bearer token-a");
    expect(network.headers[0]?.Authorization).toBeUndefined();
  });

  test("reports the most input each model accepts, when listed", async () => {
    const row = { display_name: "GPT", visibility: "list" };
    const network = fakeNetwork({
      catalog: () =>
        json({
          models: [
            {
              ...row,
              slug: "gpt-long",
              context_window: 272_000,
              max_context_window: 872_000,
            },
            {
              ...row,
              slug: "gpt-short",
              context_window: 272_000,
              max_context_window: null,
            },
            { ...row, slug: "gpt-unknown" },
          ],
        }),
    });

    const result = await createChatgptModelDiscovery({
      fetchJson: network.fetchJson,
    })("token-a");

    expect(
      result.ok &&
        result.models.map((model) => [model.id, model.contextWindowTokens]),
    ).toEqual([
      ["gpt-long", 872_000],
      ["gpt-short", 272_000],
      ["gpt-unknown", undefined],
    ]);
  });

  test("falls back to a known release when the registry is unreadable", async () => {
    for (const release of [
      () => json({}, 503),
      () => json({ version: "latest; rm" }),
      () => {
        throw new Error("offline");
      },
    ]) {
      const network = fakeNetwork({ release });
      const discover = createChatgptModelDiscovery({
        fetchJson: network.fetchJson,
      });
      const result = await discover("token-a");
      expect(result.ok).toBe(true);
      const version = catalogUrls(network.urls)[0]?.searchParams.get(
        "client_version",
      );
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  test("reports sign-in and catalog failures without models", async () => {
    for (const [status, reason] of [
      [401, "sign_in_required"],
      [403, "sign_in_required"],
      [500, "discovery_failed"],
    ] as const) {
      const network = fakeNetwork({ catalog: () => json({}, status) });
      const discover = createChatgptModelDiscovery({
        fetchJson: network.fetchJson,
      });
      expect(await discover("token-a")).toEqual({ ok: false, reason });
    }
    const malformed = fakeNetwork({ catalog: () => json({ models: "nope" }) });
    expect(
      await createChatgptModelDiscovery({ fetchJson: malformed.fetchJson })(
        "token-a",
      ),
    ).toEqual({ ok: false, reason: "discovery_failed" });
  });

  test("caches per token, shares concurrent loads, and refreshes on request", async () => {
    let clock = 0;
    const network = fakeNetwork();
    const discover = createChatgptModelDiscovery({
      fetchJson: network.fetchJson,
      now: () => clock,
    });

    await Promise.all([discover("token-a"), discover("token-a")]);
    expect(catalogUrls(network.urls)).toHaveLength(1);

    await discover("token-a");
    expect(catalogUrls(network.urls)).toHaveLength(1);

    await discover("token-a", true);
    expect(catalogUrls(network.urls)).toHaveLength(2);

    await discover("token-b");
    expect(catalogUrls(network.urls)).toHaveLength(3);

    clock += 10 * 60_000;
    await discover("token-b");
    expect(catalogUrls(network.urls)).toHaveLength(4);
  });

  test("does not cache failures", async () => {
    let fail = true;
    const network = fakeNetwork({
      catalog: () => (fail ? json({}, 500) : json(CATALOG)),
    });
    const discover = createChatgptModelDiscovery({
      fetchJson: network.fetchJson,
    });
    expect((await discover("token-a")).ok).toBe(false);
    fail = false;
    expect((await discover("token-a")).ok).toBe(true);
  });
});
