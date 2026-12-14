/**
 * Managed proxy context resolver.
 *
 * Resolves the prerequisites for calling the platform: the platform base URL
 * and an assistant API key stored as a secure credential.
 */

import { getPlatformBaseUrl } from "../../config/env.js";
import { credentialKey } from "../../security/credential-key.js";
import { getSecureKeyAsync } from "../../security/secure-keys.js";

/** Storage key for the assistant API key credential. */
const ASSISTANT_API_KEY_STORAGE_KEY = credentialKey(
  "vellum",
  "assistant_api_key",
);

export interface ManagedProxyContext {
  /** Whether managed proxy prerequisites are satisfied. */
  enabled: boolean;
  /** Platform base URL (without trailing slash), or empty string if unavailable. */
  platformBaseUrl: string;
  /** Assistant API key for authenticating with the managed proxy, or empty string if unavailable. */
  assistantApiKey: string;
}

/**
 * Cached result of the last `resolveManagedProxyContext()` call.
 * Updated every time the context is resolved (startup, credential changes).
 * Defaults to `false` so that callers see a safe value before the first
 * async resolution completes.
 */
let _managedProxyEnabled = false;

/**
 * Resolve managed proxy context from environment and secure storage.
 *
 * Returns an enabled context only when both the platform base URL and
 * the assistant API key are present. Otherwise returns a disabled context.
 */
export async function resolveManagedProxyContext(): Promise<ManagedProxyContext> {
  const platformBaseUrl = getPlatformBaseUrl().replace(/\/+$/, "");
  const assistantApiKey =
    (await getSecureKeyAsync(ASSISTANT_API_KEY_STORAGE_KEY)) ?? "";
  const enabled = !!platformBaseUrl && !!assistantApiKey;
  _managedProxyEnabled = enabled;

  return { enabled, platformBaseUrl, assistantApiKey };
}

/**
 * Check whether managed proxy prerequisites are available.
 * Shorthand for checking that both platform URL and assistant API key exist.
 */
export async function hasManagedProxyPrereqs(): Promise<boolean> {
  return (await resolveManagedProxyContext()).enabled;
}
