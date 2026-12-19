import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { Link } from "react-router";

import { Typography } from "@vellumai/design-library";
import {
  Select,
  type SelectOption,
} from "@vellumai/design-library/components/select";
import { toast } from "@vellumai/design-library/components/toast";
import { AgentMailSetupWizard } from "@/domains/channels/components/agentmail-setup-wizard";
import { ConnectedChannelHeader } from "@/domains/channels/components/connected-channel-header";
import { isChannelConversation } from "@/domains/chat/utils/conversation-channel";
import {
  integrationsAgentmailConfigGetSetQueryData,
  useIntegrationsAgentmailConversationPostMutation,
} from "@/generated/daemon/@tanstack/react-query.gen";
import type { IntegrationsAgentmailConfigGetResponse } from "@/generated/daemon/types.gen";
import { useConversationListQuery } from "@/hooks/conversation-queries";
import { Trans, useTranslation } from "@/i18n";
import type { AssistantChannelState } from "@/types/channel-types";
import { getChannelLabel } from "@/utils/channel-presentation";
import { routes } from "@/utils/routes";

export interface AgentMailSectionProps {
  assistantId: string;
  config: IntegrationsAgentmailConfigGetResponse;
  health?: AssistantChannelState["health"];
  disconnectPending: boolean;
  onDisconnect?: () => void;
}

/** Email over AgentMail: setup until an inbox is connected, then its settings. */
export function AgentMailSection({
  assistantId,
  config,
  health,
  disconnectPending,
  onDisconnect,
}: AgentMailSectionProps) {
  if (!config.connected) {
    return (
      <AgentMailSetupWizard assistantId={assistantId} hasKey={config.hasKey} />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <ConnectedChannelHeader
        health={health}
        address={config.address}
        pending={disconnectPending}
        onDisconnect={onDisconnect}
      />
      <EmailConversationSelect
        assistantId={assistantId}
        conversationId={config.conversationId}
      />
      <Typography
        as="p"
        variant="body-small-default"
        className="text-[color:var(--content-tertiary)]"
      >
        <Trans
          i18nKey="agentMailSection.ownAddress"
          ns="channels"
          components={{
            contacts: <Link to={routes.contacts.root} className="underline" />,
          }}
        />
      </Typography>
    </div>
  );
}

/** Which conversation new mail wakes. */
function EmailConversationSelect({
  assistantId,
  conversationId,
}: {
  assistantId: string;
  conversationId: string | undefined;
}) {
  const { t } = useTranslation("channels");
  const queryClient = useQueryClient();
  const path = { assistant_id: assistantId };
  const { conversations, hasData } = useConversationListQuery(assistantId);

  const save = useIntegrationsAgentmailConversationPostMutation({
    onSuccess: (config) =>
      integrationsAgentmailConfigGetSetQueryData(
        queryClient,
        { path },
        () => config,
      ),
    onError: () => toast.error(t("agentMailSection.conversationSaveFailed")),
  });

  const options = useMemo(() => {
    // Conversations on another channel come first: hearing about mail on a
    // phone is the usual reason to pick one.
    const ordered = [
      ...conversations.filter(isChannelConversation),
      ...conversations.filter((row) => !isChannelConversation(row)),
    ];
    return [
      { value: null, label: t("agentMailSection.conversationPerThread") },
      ...ordered.map(
        (row): SelectOption<string> => ({
          value: row.conversationId,
          label: row.title || t("agentMailSection.untitledConversation"),
          ...(isChannelConversation(row)
            ? { suffix: getChannelLabel(row.originChannel) }
            : {}),
        }),
      ),
    ];
  }, [conversations, t]);

  const choose = (next: string | null) =>
    save.mutate({ path, body: { conversationId: next } });
  const missing =
    hasData &&
    conversationId !== undefined &&
    !conversations.some((row) => row.conversationId === conversationId);

  return (
    <Select
      label={t("agentMailSection.conversationLabel")}
      helperText={t("agentMailSection.conversationHelper")}
      placeholder={
        missing ? t("agentMailSection.conversationMissing") : undefined
      }
      value={missing ? "" : (conversationId ?? null)}
      options={options}
      disabled={!hasData || save.isPending}
      onChange={choose}
      onSelectNone={() => choose(null)}
    />
  );
}
