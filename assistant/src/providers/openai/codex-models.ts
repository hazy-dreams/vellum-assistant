/** Base URL of the Codex endpoint the ChatGPT subscription serves. */
export const CODEX_SUBSCRIPTION_BASE_URL =
  "https://chatgpt.com/backend-api/codex";

/**
 * Whether `model` is a bare model ID the ChatGPT subscription route can carry.
 * OpenAI decides which models an account can use when the model is called.
 */
export function isCodexModelId(model: string): boolean {
  return /^[\w.:-]{1,128}$/.test(model);
}
