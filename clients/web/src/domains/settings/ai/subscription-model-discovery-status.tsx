import { Button } from "@vellumai/design-library/components/button";
import { Typography } from "@vellumai/design-library/components/typography";

import { useTranslation } from "@/i18n";

import type { SubscriptionModelDiscovery } from "./use-subscription-models";

interface SubscriptionModelDiscoveryStatusProps<Model extends { id: string }> {
  discovery: SubscriptionModelDiscovery<Model>;
  copy: "claudeModelDiscovery" | "chatgptModelDiscovery";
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
      ? t(`${copy}.updateRequired`)
      : discovery.status === "loading"
        ? t(`${copy}.loading`)
        : discovery.isStale
          ? t(`${copy}.stale`)
          : discovery.models.length === 0
            ? t(`${copy}.empty`)
            : t(`${copy}.ready`));
  return (
    <div className="space-y-1">
      <Typography variant="body-small-default" as="p" role="status">
        {message}
      </Typography>
      {discovery.error && discovery.fetchedAt ? (
        <Typography variant="body-small-default" as="p">
          {t(`${copy}.stale`)}
        </Typography>
      ) : null}
      {updatedAt && Number.isFinite(updatedAt.getTime()) ? (
        <Typography
          variant="body-small-default"
          as="p"
          className="text-[var(--content-tertiary)]"
        >
          {t(`${copy}.updatedAt`, {
            time: updatedAt.toLocaleString(i18n.language),
          })}
        </Typography>
      ) : null}
      {missingSelection ? (
        <Typography variant="body-small-default" as="p">
          {t(`${copy}.selectionUnavailable`, { model: selectedModel })}
        </Typography>
      ) : null}
      <Button
        variant="link"
        size="compact"
        loading={discovery.isRefreshing}
        onClick={() => void discovery.refresh()}
      >
        {t(discovery.status === "error" ? `${copy}.retry` : `${copy}.refresh`)}
      </Button>
    </div>
  );
}
