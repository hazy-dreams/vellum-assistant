import { inferenceModelsDiscoverchatgptPost } from "@/generated/daemon/sdk.gen";
import type { ChatgptDiscoveredModel } from "@/generated/daemon/types.gen";
import { useTranslation } from "@/i18n";

import {
  type SubscriptionModelDiscovery,
  subscriptionModelsOptions,
  useSubscriptionModels,
} from "./use-subscription-models";

export const chatgptModelsQueryKey = (assistantId: string) =>
  ["chatgpt-subscription-models", assistantId] as const;

export function chatgptModelsOptions(assistantId: string, refresh = false) {
  return subscriptionModelsOptions(
    chatgptModelsQueryKey(assistantId),
    async (signal) => {
      const { data } = await inferenceModelsDiscoverchatgptPost({
        path: { assistant_id: assistantId },
        body: { refresh },
        signal,
        throwOnError: true,
      });
      return data;
    },
  );
}

export type ChatgptModelDiscovery =
  SubscriptionModelDiscovery<ChatgptDiscoveredModel>;

export function useChatgptModels(
  assistantId: string,
  enabled: boolean,
): ChatgptModelDiscovery {
  const { t } = useTranslation("settings");
  return useSubscriptionModels({
    assistantId,
    enabled,
    capability: "chatgptModelDiscovery",
    options: (refresh) => chatgptModelsOptions(assistantId, refresh),
    messages: {
      supportFailed: t("chatgptModelDiscovery.supportFailed"),
      loadFailed: t("chatgptModelDiscovery.loadFailed"),
    },
  });
}
