import { createHash } from "node:crypto";

import { z } from "zod";

import { CODEX_SUBSCRIPTION_BASE_URL, isCodexModelId } from "./codex-models.js";

// OpenAI tailors the subscription catalog to the requesting Codex release, so
// discovery asks as the latest published release. The fallback is used only
// when the registry cannot be read.
const LATEST_CODEX_RELEASE_URL =
  "https://registry.npmjs.org/@openai/codex/latest";
const FALLBACK_CODEX_VERSION = "0.177.4";
const CACHE_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export const ChatgptDiscoveredModelSchema = z
  .object({
    provider: z.literal("chatgpt"),
    id: z.string(),
    displayName: z.string(),
    /** The most input the subscription accepts for this model, when listed. */
    contextWindowTokens: z.number().optional(),
  })
  .meta({ id: "ChatgptDiscoveredModel" });

export type ChatgptDiscoveredModel = z.infer<
  typeof ChatgptDiscoveredModelSchema
>;

export type ChatgptModelDiscoveryResult =
  | { ok: true; models: ChatgptDiscoveredModel[]; fetchedAt: string }
  | { ok: false; reason: "sign_in_required" | "discovery_failed" };

const ReleaseSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
});

const CatalogSchema = z.object({
  models: z
    .array(
      z.object({
        slug: z.string(),
        display_name: z.string().trim().min(1).max(200),
        visibility: z.string(),
        context_window: z.number().int().positive().nullish(),
        max_context_window: z.number().int().positive().nullish(),
      }),
    )
    .max(500),
});

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) {
    return null;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    return null;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function getJson(
  fetchJson: Fetch,
  url: URL,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  const response = await fetchJson(url, {
    method: "GET",
    headers: { Accept: "application/json", ...headers },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return { status: response.status, body: null };
  }
  return { status: response.status, body: await readJson(response) };
}

/**
 * Lists the ChatGPT subscription models offered to the signed-in account
 * without sending a generation request. Results are cached briefly per access
 * token, and concurrent callers share one request.
 */
export function createChatgptModelDiscovery({
  fetchJson = fetch,
  now = Date.now,
}: { fetchJson?: Fetch; now?: () => number } = {}) {
  let release: { version: string; expiresAt: number } | undefined;
  let catalog:
    | {
        key: string;
        pending?: Promise<ChatgptModelDiscoveryResult>;
        result?: Extract<ChatgptModelDiscoveryResult, { ok: true }>;
        expiresAt?: number;
      }
    | undefined;

  async function latestCodexVersion(): Promise<string> {
    if (release && release.expiresAt > now()) {
      return release.version;
    }
    try {
      const { body } = await getJson(
        fetchJson,
        new URL(LATEST_CODEX_RELEASE_URL),
        {},
      );
      const parsed = ReleaseSchema.safeParse(body);
      if (parsed.success) {
        release = {
          version: parsed.data.version,
          expiresAt: now() + CACHE_TTL_MS,
        };
        return release.version;
      }
    } catch {
      // The last known release, then the fallback, still lists models.
    }
    return release?.version ?? FALLBACK_CODEX_VERSION;
  }

  async function load(token: string): Promise<ChatgptModelDiscoveryResult> {
    try {
      const url = new URL(`${CODEX_SUBSCRIPTION_BASE_URL}/models`);
      url.searchParams.set("client_version", await latestCodexVersion());
      const { status, body } = await getJson(fetchJson, url, {
        Authorization: `Bearer ${token}`,
      });
      if (status === 401 || status === 403) {
        return { ok: false, reason: "sign_in_required" };
      }
      const parsed = CatalogSchema.safeParse(body);
      if (!parsed.success) {
        return { ok: false, reason: "discovery_failed" };
      }
      const models = new Map<string, ChatgptDiscoveredModel>();
      for (const row of parsed.data.models) {
        if (
          row.visibility === "list" &&
          isCodexModelId(row.slug) &&
          !models.has(row.slug)
        ) {
          const contextWindowTokens =
            row.max_context_window ?? row.context_window;
          models.set(row.slug, {
            provider: "chatgpt",
            id: row.slug,
            displayName: row.display_name,
            ...(contextWindowTokens ? { contextWindowTokens } : {}),
          });
        }
      }
      return {
        ok: true,
        models: [...models.values()],
        fetchedAt: new Date(now()).toISOString(),
      };
    } catch {
      return { ok: false, reason: "discovery_failed" };
    }
  }

  return async function discover(
    token: string,
    refresh = false,
  ): Promise<ChatgptModelDiscoveryResult> {
    const key = createHash("sha256").update(token).digest("hex");
    if (catalog?.key !== key) {
      catalog = { key };
    }
    const entry = catalog;
    if (refresh && !entry.pending) {
      entry.result = undefined;
    }
    if (entry.result && (entry.expiresAt ?? 0) > now()) {
      return structuredClone(entry.result);
    }
    entry.pending ??= load(token)
      .then((result) => {
        if (result.ok) {
          entry.result = result;
          entry.expiresAt = now() + CACHE_TTL_MS;
        }
        return result;
      })
      .finally(() => {
        entry.pending = undefined;
      });
    return structuredClone(await entry.pending);
  };
}

export const discoverChatgptModels = createChatgptModelDiscovery();
