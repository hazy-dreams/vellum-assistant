import { deriveLocalAssistantHealth } from "@/assistant/local-health";
import { healthzGet, lifecycleRestartPost } from "@/generated/daemon/sdk.gen";

const POLL_INTERVAL_MS = 2_000;
const POLL_REQUEST_TIMEOUT_MS = 10_000;
/** Covers the CLI's worst case for stopping a stuck assistant and a slow start. */
const RESTART_TIMEOUT_MS = 4 * 60_000;

export type RemoteRestartOutcome =
  "back" | "not-back" | "refused" | "too-old" | "unreachable";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether a healthy process other than the one started at `replaced` answers. */
async function hasRestarted(
  assistantId: string,
  replaced: string,
): Promise<boolean> {
  try {
    const { data, response } = await healthzGet({
      path: { assistant_id: assistantId },
      signal: AbortSignal.timeout(POLL_REQUEST_TIMEOUT_MS),
      throwOnError: false,
    });
    return (
      response?.ok === true &&
      data !== undefined &&
      data.startedAt !== replaced &&
      deriveLocalAssistantHealth({ ok: true, data }) === "healthy"
    );
  } catch {
    // Expected while the assistant is down.
    return false;
  }
}

/**
 * Ask the assistant to restart itself on the machine it runs on, then wait for
 * its replacement to answer.
 */
export async function restartRemoteAssistant(
  assistantId: string,
  onBegun: () => void,
): Promise<RemoteRestartOutcome> {
  const { data, response } = await lifecycleRestartPost({
    path: { assistant_id: assistantId },
    throwOnError: false,
  });
  // 502 to 504 come from a gateway or tunnel that can't reach the assistant.
  if (!response || (response.status >= 502 && response.status <= 504)) {
    return "unreachable";
  }
  if (response.status === 404) {
    return "too-old";
  }
  if (!response.ok || !data) {
    return "refused";
  }

  onBegun();
  const deadline = Date.now() + RESTART_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await wait(POLL_INTERVAL_MS);
    if (await hasRestarted(assistantId, data.startedAt)) {
      return "back";
    }
  }
  return "not-back";
}
