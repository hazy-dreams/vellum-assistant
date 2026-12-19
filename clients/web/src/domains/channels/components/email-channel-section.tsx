import { useQuery } from "@tanstack/react-query";
import { CircleCheck, ExternalLink, Info } from "lucide-react";
import { useEffect, useState } from "react";

import { Select } from "@vellumai/design-library/components/select";
import { toast } from "@vellumai/design-library/components/toast";
import { ByoServiceCard } from "@/components/byo-service-card";
import { ExternalAnchor } from "@/components/external-anchor";
import { SaveButton } from "@/components/service-form-controls";
import { AgentMailSection } from "@/domains/channels/components/agentmail-section";
import { integrationsAgentmailConfigGetOptions } from "@/generated/daemon/@tanstack/react-query.gen";
import { credentialsInspectPost } from "@/generated/daemon/sdk.gen";
import { Trans, useTranslation } from "@/i18n";
import {
  EMAIL_WEBHOOK_PROVIDERS,
  type EmailWebhookProvider,
} from "@/lib/provider-catalogs";
import { captureError } from "@/lib/sentry/capture-error";
import type { AssistantChannelState } from "@/types/channel-types";
import { shouldRetryDaemonError } from "@/utils/daemon-errors";
import { getLocalSetting, setLocalSetting } from "@/utils/local-settings";
import { LS_EMAIL_BYO_PROVIDER } from "@/utils/local-settings-keys";

const AGENTMAIL = "agentmail";

export interface EmailChannelSectionProps {
  assistantId: string;
  health?: AssistantChannelState["health"];
  disconnectPending: boolean;
  onDisconnect?: () => void;
}

/** The Email channel: which provider carries it, and that provider's setup. */
export function EmailChannelSection({
  assistantId,
  health,
  disconnectPending,
  onDisconnect,
}: EmailChannelSectionProps) {
  const { t } = useTranslation("channels");
  const [picked, setPicked] = useState<string | null>(null);

  // Asked rather than version-gated: an assistant without these routes can
  // report the same version as one with them.
  const agentMail = useQuery({
    ...integrationsAgentmailConfigGetOptions({
      path: { assistant_id: assistantId },
    }),
    retry: false,
  });

  // What is connected wins over what this browser last looked at.
  const providerId =
    picked ??
    (agentMail.data?.connected
      ? AGENTMAIL
      : getLocalSetting(LS_EMAIL_BYO_PROVIDER, "resend"));
  const webhookProvider =
    EMAIL_WEBHOOK_PROVIDERS.find(({ id }) => id === providerId) ??
    EMAIL_WEBHOOK_PROVIDERS[0]!;
  const showAgentMail = providerId === AGENTMAIL && agentMail.data;

  return (
    <ByoServiceCard
      id="email"
      title={t("emailChannelSection.title")}
      subtitle={t("emailChannelSection.subtitle")}
    >
      {agentMail.isPending ? null : (
        <div className="space-y-4">
          <Select
            label={t("emailChannelSection.providerLabel")}
            value={showAgentMail ? AGENTMAIL : webhookProvider.id}
            onChange={setPicked}
            options={[
              ...(agentMail.data
                ? [{ value: AGENTMAIL, label: "AgentMail" }]
                : []),
              ...EMAIL_WEBHOOK_PROVIDERS.map((provider) => ({
                value: provider.id,
                label: provider.displayName,
              })),
            ]}
          />
          {showAgentMail ? (
            <AgentMailSection
              assistantId={assistantId}
              config={showAgentMail}
              health={health}
              disconnectPending={disconnectPending}
              onDisconnect={onDisconnect}
            />
          ) : (
            <WebhookProviderForm
              assistantId={assistantId}
              provider={webhookProvider}
            />
          )}
        </div>
      )}
    </ByoServiceCard>
  );
}

/** A provider the assistant sets up in chat, through that provider's skill. */
function WebhookProviderForm({
  assistantId,
  provider,
}: {
  assistantId: string;
  provider: EmailWebhookProvider;
}) {
  const { t } = useTranslation("channels");

  const credentialQuery = useQuery({
    queryKey: ["byoEmailCredential", assistantId, provider.id],
    queryFn: async () => {
      const { data } = await credentialsInspectPost({
        path: { assistant_id: assistantId },
        body: { service: provider.id, field: "api_key" },
        throwOnError: true,
      });
      return data;
    },
    staleTime: 60_000,
    retry: shouldRetryDaemonError,
    meta: { errorContext: "byo_email_credential_check" },
  });

  useEffect(() => {
    if (!credentialQuery.error) {
      return;
    }
    captureError(credentialQuery.error, {
      context: "byo_email_credential_check",
      bestEffort: true,
    });
  }, [credentialQuery.error]);

  const configured = credentialQuery.data?.hasSecret === true;

  return (
    <>
      <div className="flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-3 text-body-small-default text-[var(--content-tertiary)]">
        {configured ? (
          <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--system-positive-strong)]" />
        ) : (
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--system-positive-strong)]" />
        )}
        <div className="flex flex-col gap-1">
          <span>
            <Trans
              i18nKey={
                configured
                  ? "emailChannelSection.apiKeyConfigured"
                  : "emailChannelSection.setupInstructions"
              }
              ns="channels"
              values={{
                providerName: provider.displayName,
                setupSkill: provider.setupSkill,
              }}
              components={{
                code: (
                  <code className="rounded bg-[var(--surface-active)] px-1 py-0.5 text-[12px]" />
                ),
              }}
            />
          </span>
          <ExternalAnchor
            href={provider.docsUrl}
            tone="default"
            className="inline-flex items-center gap-1"
            glyph={false}
          >
            {t("emailChannelSection.openProvider", {
              providerName: provider.displayName,
            })}
            <ExternalLink className="h-3 w-3" />
          </ExternalAnchor>
        </div>
      </div>
      <SaveButton
        disabled={false}
        onClick={() => {
          setLocalSetting(LS_EMAIL_BYO_PROVIDER, provider.id);
          toast.success(t("emailChannelSection.saveSuccessToast"));
        }}
      />
    </>
  );
}
