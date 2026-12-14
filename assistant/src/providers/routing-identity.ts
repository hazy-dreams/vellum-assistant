/**
 * Routing-identity translation and the connection-resolution error type.
 *
 * This is a leaf module shared by `connection-resolution.ts` and
 * `usage/attribution.ts`. Keep its imports to leaves (codecs, constants,
 * error base classes): an import from anything that reaches the provider
 * registry creates an import cycle through retry/attribution, and the
 * compiled binary's cyclic-module lowering destabilizes bindings in
 * graphs containing a cycle.
 */

import { ConfigError } from "../util/errors.js";
import { CHATGPT_SUBSCRIPTION_CONNECTION_NAME } from "./inference/auth.js";
import { isCodexModelId } from "./openai/codex-models.js";

/**
 * Error raised when a `provider_connection` reference cannot be resolved
 * because the configuration is broken (DB lookup throws, no such row, or
 * the connection's provider does not match the resolving profile's
 * declared provider). These are deterministic configuration bugs that
 * should fail loudly rather than silently rerouting.
 */
export class ConnectionResolutionError extends ConfigError {
  public readonly model?: string;
  public readonly profileName?: string;

  constructor(
    public readonly connectionName: string,
    public readonly reason:
      | "lookup_failed"
      | "not_found"
      | "provider_mismatch"
      | "missing_connection"
      | "model_incompatible"
      | "missing_credential"
      | "adapter_unavailable",
    message: string,
    options?: { cause?: unknown; model?: string; profileName?: string },
  ) {
    super(message, { cause: options?.cause });
    this.name = "ConnectionResolutionError";
    this.model = options?.model;
    this.profileName = options?.profileName;
  }
}

/**
 * Translate a routing-identity provider into its dispatch target. "chatgpt"
 * routes through the chatgpt-subscription connection with an openai
 * upstream. Returns null for real providers. Throws `model_incompatible` when
 * a chatgpt model is not a bare model ID: loud and explainable, never a soft
 * fall-through to the default transport.
 */
export function resolveRoutingIdentity(
  provider: string | undefined,
  model: string | undefined,
): { connectionName: string; expectedProvider: string } | null {
  if (provider === "chatgpt") {
    if (model && !isCodexModelId(model)) {
      throw new ConnectionResolutionError(
        CHATGPT_SUBSCRIPTION_CONNECTION_NAME,
        "model_incompatible",
        `provider "chatgpt" cannot route model "${model}": it is not a ChatGPT model ID.`,
        { model },
      );
    }
    return {
      connectionName: CHATGPT_SUBSCRIPTION_CONNECTION_NAME,
      expectedProvider: "openai",
    };
  }
  return null;
}
