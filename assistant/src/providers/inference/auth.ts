import { z } from "zod";

import { PROVIDER_CATALOG } from "../model-catalog.js";

// ---------------------------------------------------------------------------
// Auth discriminated union (stored in provider_connections.auth as JSON)
// ---------------------------------------------------------------------------

/**
 * Auth configuration stored in the `provider_connections` table.
 *
 * Runtime-supported variants:
 *   - api_key: look up `credential` in vault, inject as bearer/provider header.
 *   - none: no auth (e.g. Ollama running locally).
 *   - oauth_subscription: OAuth-based subscription auth (e.g. ChatGPT Codex).
 *   - service_account: Google service-account JSON key (Vertex AI); signs a
 *     JWT and exchanges it for a bearer token at the embedded token_uri.
 */
export const AuthSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("api_key"),
      credential: z.string().min(1),
    }),
    z.object({
      type: z.literal("none"),
    }),
    z.object({
      type: z.literal("oauth_subscription"),
      credential: z.string().min(1),
    }),
    z.object({
      type: z.literal("service_account"),
      credential: z.string().min(1),
    }),
  ])
  .meta({ id: "Auth" });

export type Auth = z.infer<typeof AuthSchema>;

/**
 * Derive the auth configuration a provider implies when a client omits an
 * explicit `auth` object: keyless catalog providers (`setupMode: "keyless"`,
 * e.g. ollama) need none, and every other provider authenticates by API key. Returns
 * null when an API key is required but no credential was supplied, so route
 * handlers can reject with a 400. `oauth_subscription` is never derived —
 * the ChatGPT PKCE routes own that connection.
 */
export function deriveAuthForProvider(
  provider: string,
  credential?: string,
): Auth | null {
  const entry = PROVIDER_CATALOG.find((p) => p.id === provider);
  if (entry?.setupMode === "keyless") {
    return { type: "none" };
  }
  if (provider === "openai-compatible") {
    // Custom endpoints have no fixed auth story: local servers are usually
    // keyless, hosted ones keyed. Credential presence decides.
    return credential ? { type: "api_key", credential } : { type: "none" };
  }
  return credential ? { type: "api_key", credential } : null;
}

// ---------------------------------------------------------------------------
// ResolvedAuth — what the dispatcher hands to each adapter
// ---------------------------------------------------------------------------

/**
 * The resolved form of an Auth, produced by the dispatcher before calling
 * an adapter. Adapters are pure functions of (ResolvedAuth, request) → response
 * and never access the vault themselves.
 */
export type ResolvedAuth =
  | { kind: "header"; headers: Record<string, string>; baseUrl?: string }
  | { kind: "none"; baseUrl?: string };

// ---------------------------------------------------------------------------
// Valid provider identifiers — derived from PROVIDER_CATALOG
// ---------------------------------------------------------------------------
//
// PROVIDER_CATALOG (in `model-catalog.ts`) is the single source of truth for
// the closed set of inference-provider identifiers. The list below is
// derived at module load; adding a provider to the catalog automatically
// extends `VALID_CONNECTION_PROVIDERS` and `ConnectionProviderSchema`.
//
// Trade-off: because `PROVIDER_CATALOG` is a runtime value, the
// `ConnectionProvider` static type is `string` rather than a narrow
// literal-string union. Callers that need a narrowed value should parse
// through `ConnectionProviderSchema`, which still rejects unknown
// providers at runtime.

export const VALID_CONNECTION_PROVIDERS: readonly string[] = [
  ...new Set([
    ...PROVIDER_CATALOG.map((p) => p.id),
    // The ChatGPT-subscription row stores the "chatgpt" routing identity in
    // its `provider` column: the row IS the subscription route (auth
    // modality = provider identity), and dispatch derives the openai
    // upstream per-request. Allowlisted explicitly or the DB loaders would
    // drop the persisted row.
    "chatgpt",
  ]),
];

export type ConnectionProvider = string;

/**
 * Name of the single ChatGPT-subscription connection row (created by the
 * ChatGPT sign-in flows). The "chatgpt" routing identity dispatches through
 * this row with an openai upstream.
 */
export const CHATGPT_SUBSCRIPTION_CONNECTION_NAME = "chatgpt-subscription";

/**
 * Provider values that name a routing identity. Dispatch translates them
 * to a connection row and an upstream factory id via
 * `resolveRoutingIdentity`. `chatgpt` has no adapter factory (upstream is
 * always openai). Identity profiles carry no provider_connection;
 * backfill and materialization must not stamp one.
 */
export const ROUTING_IDENTITY_PROVIDERS: ReadonlySet<string> = new Set([
  "chatgpt",
]);

export const ConnectionProviderSchema = z
  .enum(VALID_CONNECTION_PROVIDERS as readonly [string, ...string[]])
  .meta({ id: "ConnectionProvider" });

// ---------------------------------------------------------------------------
// Per-connection model entries (openai-compatible)
// ---------------------------------------------------------------------------

export const ConnectionModelSchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string().min(1).optional(),
  })
  .meta({ id: "ConnectionModel" });
export type ConnectionModel = z.infer<typeof ConnectionModelSchema>;

/**
 * Providers whose connections require an explicit `baseUrl` and non-empty
 * `models` list (openai-compatible endpoints have no fixed upstream, so the
 * user must supply both).
 */
/**
 * An openai-compatible connection whose endpoint is opencode.ai is an
 * OpenCode connection: zen/go rejects requests without the session headers
 * only the opencode adapter and probe send, so the generic adapter can never
 * dispatch against it. Applied on create so the row is stored as provider
 * "opencode" and every provider-keyed path treats it as one.
 */
export function normalizeConnectionProvider(
  provider: string,
  baseUrl: unknown,
): string {
  if (provider !== "openai-compatible" || typeof baseUrl !== "string") {
    return provider;
  }
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return provider;
  }
  return host === "opencode.ai" || host.endsWith(".opencode.ai")
    ? "opencode"
    : provider;
}

export const PROVIDERS_REQUIRING_BASE_URL_AND_MODELS: ReadonlySet<string> =
  new Set(["openai-compatible"]);

/**
 * Providers that persist a client-supplied `baseUrl`. openai-compatible
 * requires one (see above); ollama has a well-known local default and treats
 * a stored URL as an optional override. Every other provider derives its
 * upstream from the catalog and rejects a client-supplied `baseUrl` so a
 * keyed connection cannot be pointed at an attacker-controlled host.
 */
export const PROVIDERS_ALLOWING_CUSTOM_BASE_URL: ReadonlySet<string> = new Set([
  ...PROVIDERS_REQUIRING_BASE_URL_AND_MODELS,
  "ollama",
  "opencode",
]);

// ---------------------------------------------------------------------------
// Full connection shape used by CRUD layer
// ---------------------------------------------------------------------------

export const ProviderConnectionSchema = z
  .object({
    name: z.string().min(1),
    provider: ConnectionProviderSchema,
    auth: AuthSchema,
    label: z.string().min(1).nullable(),
    baseUrl: z.string().url().nullable(),
    models: z.array(ConnectionModelSchema).nullable(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .meta({ id: "ProviderConnection" });

export type ProviderConnection = z.infer<typeof ProviderConnectionSchema>;
