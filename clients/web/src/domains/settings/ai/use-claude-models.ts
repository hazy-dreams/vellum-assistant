import { inferenceModelsDiscoverPost } from "@/generated/daemon/sdk.gen";
import { useTranslation } from "@/i18n";

import { type ClaudeDiscoveredModel } from "./claude-model-options";
import {
  type SubscriptionModelDiscovery,
  subscriptionModelsOptions,
  useSubscriptionModels,
} from "./use-subscription-models";

export const claudeModelsQueryKey = (assistantId: string) =>
  ["claude-agent-sdk-models", assistantId] as const;

export function claudeModelsOptions(assistantId: string, refresh = false) {
  return subscriptionModelsOptions(
    claudeModelsQueryKey(assistantId),
    async (signal) => {
      const { data } = await inferenceModelsDiscoverPost({
        path: { assistant_id: assistantId },
        body: { provider: "claude-agent-sdk", refresh },
        signal,
        throwOnError: true,
      });
      return data;
    },
  );
}

export type ClaudeModelDiscovery =
  SubscriptionModelDiscovery<ClaudeDiscoveredModel>;

export function useClaudeModels(
  assistantId: string,
  enabled: boolean,
): ClaudeModelDiscovery {
  const { t } = useTranslation("settings");
  return useSubscriptionModels({
    assistantId,
    enabled,
    capability: "claudeAgentSdkModelDiscovery",
    options: (refresh) => claudeModelsOptions(assistantId, refresh),
    messages: {
      supportFailed: t("claudeModelDiscovery.supportFailed"),
      loadFailed: t("claudeModelDiscovery.loadFailed"),
    },
  });
}
