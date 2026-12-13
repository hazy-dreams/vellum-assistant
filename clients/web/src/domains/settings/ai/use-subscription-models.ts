import {
  type QueryKey,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import {
  assistantCapabilityOptions,
  type AssistantCapability,
} from "@/hooks/use-assistant-capability";
import { useIsOrgReady } from "@/hooks/use-is-org-ready";
import { ApiError, badRequestMessage } from "@/utils/api-errors";

export interface SubscriptionModelDiscovery<Model> {
  models: readonly Model[];
  status: "disabled" | "loading" | "unsupported" | "error" | "ready";
  isRefreshing: boolean;
  isStale: boolean;
  fetchedAt: string | undefined;
  error: string | null;
  refresh: () => Promise<void>;
}

const NO_MODELS: readonly never[] = [];

interface DiscoveredModels<Model> {
  models: Model[];
  fetchedAt: string;
}

/** Discovery reads live account state, so the cached read uses a POST. */
export function subscriptionModelsOptions<Model>(
  queryKey: QueryKey,
  load: (signal: AbortSignal) => Promise<DiscoveredModels<Model>>,
) {
  return queryOptions({
    queryKey,
    queryFn: ({ signal }) => load(signal),
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/**
 * Loads a subscription's model choices on demand, gated on the assistant
 * advertising `capability`, and keeps the last successful list through
 * failures.
 */
export function useSubscriptionModels<Model>({
  assistantId,
  enabled,
  capability,
  options,
  messages,
}: {
  assistantId: string;
  enabled: boolean;
  capability: AssistantCapability;
  options: (
    refresh: boolean,
  ) => ReturnType<typeof subscriptionModelsOptions<Model>>;
  messages: { supportFailed: string; loadFailed: string };
}): SubscriptionModelDiscovery<Model> {
  const queryClient = useQueryClient();
  const isOrgReady = useIsOrgReady();
  const support = useQuery({
    ...assistantCapabilityOptions(capability, assistantId),
    enabled: enabled && isOrgReady,
  });
  const query = useQuery({
    ...options(false),
    enabled: enabled && isOrgReady && support.data === true && !support.isError,
  });
  const status = !enabled
    ? "disabled"
    : support.isPending
      ? "loading"
      : support.isError
        ? "error"
        : support.data !== true
          ? "unsupported"
          : query.isError
            ? "error"
            : query.isPending
              ? "loading"
              : "ready";
  const error =
    status !== "error"
      ? null
      : support.isError
        ? messages.supportFailed
        : ((query.error instanceof ApiError && query.error.status === 424
            ? query.error.message
            : badRequestMessage(query.error)) ?? messages.loadFailed);

  async function refresh() {
    if (!enabled || !isOrgReady) {
      return;
    }
    if (support.data !== true || support.isError) {
      const result = await support.refetch();
      if (result.data !== true || result.isError) {
        return;
      }
    }
    const refreshed = options(true);
    // A slow older request must not overwrite the explicitly refreshed list.
    await queryClient.cancelQueries({
      queryKey: refreshed.queryKey,
      exact: true,
    });
    try {
      await queryClient.fetchQuery({ ...refreshed, staleTime: 0 });
    } catch {
      // The query owns the error and retains its last successful result.
    }
  }

  return {
    models: query.data?.models ?? NO_MODELS,
    status,
    isRefreshing: query.isFetching || support.isFetching,
    isStale: query.data !== undefined && (query.isStale || status === "error"),
    fetchedAt: query.data?.fetchedAt,
    error,
    refresh,
  };
}
