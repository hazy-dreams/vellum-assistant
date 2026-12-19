import { Button } from "@vellumai/design-library/components/button";
import { Typography } from "@vellumai/design-library/components/typography";

import { useTranslation } from "@/i18n";

import type { SubscriptionModelDiscovery } from "./use-subscription-models";

const COPY_KEYS = {
  claudeModelDiscovery: {
    updateRequired: "claudeModelDiscovery.updateRequired",
    loading: "claudeModelDiscovery.loading",
    stale: "claudeModelDiscovery.stale",
    empty: "claudeModelDiscovery.empty",
    ready: "claudeModelDiscovery.ready",
    updatedAt: "claudeModelDiscovery.updatedAt",
    selectionUnavailable: "claudeModelDiscovery.selectionUnavailable",
    refresh: "claudeModelDiscovery.refresh",
    retry: "claudeModelDiscovery.retry",
  },
  chatgptModelDiscovery: {
    updateRequired: "chatgptModelDiscovery.updateRequired",
    loading: "chatgptModelDiscovery.loading",
    stale: "chatgptModelDiscovery.stale",
    empty: "chatgptModelDiscovery.empty",
    ready: "chatgptModelDiscovery.ready",
    updatedAt: "chatgptModelDiscovery.updatedAt",
    selectionUnavailable: "chatgptModelDiscovery.selectionUnavailable",
    refresh: "chatgptModelDiscovery.refresh",
    retry: "chatgptModelDiscovery.retry",
  },
} as const;

interface SubscriptionModelDiscoveryStatusProps<Model extends { id: string }> {
  discovery: SubscriptionModelDiscovery<Model>;
  copy: keyof typeof COPY_KEYS;
  selectedModel?: string;
  /** Whether a saved model ID is among the discovered models. */
  isListed?: (models: readonly Model[], id: string) => boolean;
}

export function SubscriptionModelDiscoveryStatus<Model extends { id: string }>({
  discovery,
  copy,
  selectedModel,
  isListed = (models, id) => models.some((model) => model.id === id),
}: SubscriptionModelDiscoveryStatusProps<Model>) {
  const { t, i18n } = useTranslation("settings");
  const keys = COPY_KEYS[copy];
  if (discovery.status === "disabled") {
    return null;
  }
  const missingSelection =
    selectedModel &&
    discovery.fetchedAt &&
    !isListed(discovery.models, selectedModel);
  const updatedAt = discovery.fetchedAt ? new Date(discovery.fetchedAt) : null;
  const message =
    discovery.error ??
    (discovery.status === "unsupported"
      ? t(keys.updateRequired)
      : discovery.status === "loading"
        ? t(keys.loading)
        : discovery.isStale
          ? t(keys.stale)
          : discovery.models.length === 0
            ? t(keys.empty)
            : t(keys.ready));
  return (
    <div className="space-y-1">
      <Typography variant="body-small-default" as="p" role="status">
        {message}
      </Typography>
      {discovery.error && discovery.fetchedAt ? (
        <Typography variant="body-small-default" as="p">
          {t(keys.stale)}
        </Typography>
      ) : null}
      {updatedAt && Number.isFinite(updatedAt.getTime()) ? (
        <Typography
          variant="body-small-default"
          as="p"
          className="text-[var(--content-tertiary)]"
        >
          {t(keys.updatedAt, {
            time: updatedAt.toLocaleString(i18n.language),
          })}
        </Typography>
      ) : null}
      {missingSelection ? (
        <Typography variant="body-small-default" as="p">
          {t(keys.selectionUnavailable, { model: selectedModel })}
        </Typography>
      ) : null}
      <Button
        variant="link"
        size="compact"
        loading={discovery.isRefreshing}
        onClick={() => void discovery.refresh()}
      >
        {t(discovery.status === "error" ? keys.retry : keys.refresh)}
      </Button>
    </div>
  );
}
