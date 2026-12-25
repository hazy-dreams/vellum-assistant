import { KeyRound } from "lucide-react";

import { Button } from "@vellumai/design-library";

import { useTranslation } from "@/i18n";

interface ProviderBillingBannerProps {
  onOpenSettings: () => void;
}

/**
 * Shown above the composer when the user's own provider account or key is out
 * of credit. Flush-mounted, so its bottom corners are square against the
 * composer.
 */
export function ProviderBillingBanner({
  onOpenSettings,
}: ProviderBillingBannerProps) {
  const { t } = useTranslation("chat");
  return (
    <div
      className="flex w-full items-center gap-3 overflow-hidden rounded-t-[10px] bg-[var(--surface-active)] px-4 py-3"
      style={{ animation: "fadeInUp 0.25s ease-out both" }}
      role="status"
      aria-label={t("providerBillingBanner.title")}
    >
      <span
        className="flex size-8 shrink-0 items-center justify-center"
        aria-hidden="true"
      >
        <KeyRound className="size-5 text-[var(--content-tertiary)]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-body-medium-default leading-tight text-[var(--content-default)]">
          {t("providerBillingBanner.title")}
        </p>
        <p className="text-label-small-default mt-0.5 text-[var(--content-tertiary)]">
          {t("providerBillingBanner.body")}
        </p>
      </div>
      <Button variant="primary" className="shrink-0" onClick={onOpenSettings}>
        {t("providerBillingBanner.openSettings")}
      </Button>
    </div>
  );
}
