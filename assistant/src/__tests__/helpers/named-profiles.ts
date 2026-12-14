/**
 * Plain user profiles under the names many tests pin conversations,
 * schedules and sessions to. Real installs define their own profiles; tests
 * seed these so a pin has something to resolve to. They point at a keyless
 * ollama connection so availability checks pass once a test seeds
 * {@link NAMED_TEST_CONNECTION}.
 */
export const NAMED_TEST_PROFILES = {
  balanced: {
    source: "user",
    provider: "ollama",
    provider_connection: "ollama-local",
    model: "llama3.2",
  },
  "quality-optimized": {
    source: "user",
    provider: "ollama",
    provider_connection: "ollama-local",
    model: "llama3.2",
  },
  "cost-optimized": {
    source: "user",
    provider: "ollama",
    provider_connection: "ollama-local",
    model: "llama3.2",
  },
  "latency-optimized": {
    source: "user",
    provider: "ollama",
    provider_connection: "ollama-local",
    model: "llama3.2",
  },
} as const;

/** The keyless connection row {@link NAMED_TEST_PROFILES} dispatch through. */
export const NAMED_TEST_CONNECTION = {
  name: "ollama-local",
  provider: "ollama",
  auth: JSON.stringify({ type: "none" }),
} as const;
