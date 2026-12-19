import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import {
  Button,
  Input,
  Notice,
  type StepperStep,
  Typography,
} from "@vellumai/design-library";
import { Select } from "@vellumai/design-library/components/select";
import { ChannelSetupWizard } from "@/components/channel-setup-wizard";
import {
  channelsReadinessGetQueryKey,
  integrationsAgentmailConfigGetQueryKey,
  integrationsAgentmailInboxesGetOptions,
  integrationsAgentmailInboxesGetQueryKey,
  useIntegrationsAgentmailConfigPostMutation,
  useIntegrationsAgentmailConnectPostMutation,
} from "@/generated/daemon/@tanstack/react-query.gen";
import { useChannelSetupSteps } from "@/hooks/use-channel-setup-steps";
import { useTranslation } from "@/i18n";
import { openExternalUrl } from "@/runtime/browser";

const AGENTMAIL_CONSOLE_URL = "https://console.agentmail.to/";

const WIZARD_STEP_IDS = ["key", "inbox"] as const;

export interface AgentMailSetupWizardProps {
  assistantId: string;
  /** A stored key is not asked for again, so setup can be finished later. */
  hasKey: boolean;
}

/** Guided setup for email over AgentMail: the API key, then the inbox. */
export function AgentMailSetupWizard({
  assistantId,
  hasKey,
}: AgentMailSetupWizardProps) {
  const { t } = useTranslation("channels");
  const steps: StepperStep[] = useMemo(
    () => [
      { id: "key", label: t("agentMailSetupWizard.stepKey") },
      { id: "inbox", label: t("agentMailSetupWizard.stepInbox") },
    ],
    [t],
  );
  const { stepId, stepIndex, goTo, onStepSelect } = useChannelSetupSteps(
    WIZARD_STEP_IDS,
    hasKey ? "inbox" : "key",
  );

  return (
    <ChannelSetupWizard
      channelLabel={t("channelMeta.email.label")}
      steps={steps}
      stepIndex={stepIndex}
      onStepSelect={onStepSelect}
    >
      {stepId === "key" ? (
        <KeyStep assistantId={assistantId} onSaved={() => goTo("inbox")} />
      ) : (
        <InboxStep assistantId={assistantId} onChangeKey={() => goTo("key")} />
      )}
    </ChannelSetupWizard>
  );
}

/** An API key, checked before it is stored. */
function KeyStep({
  assistantId,
  onSaved,
}: {
  assistantId: string;
  onSaved: () => void;
}) {
  const { t } = useTranslation("channels");
  const queryClient = useQueryClient();
  const [apiKey, setApiKey] = useState("");
  const path = { assistant_id: assistantId };

  const save = useIntegrationsAgentmailConfigPostMutation({
    onSuccess: ({ status }) => {
      if (status !== "saved") {
        return;
      }
      setApiKey("");
      // A new key can belong to another account, with other inboxes.
      queryClient.removeQueries({
        queryKey: integrationsAgentmailInboxesGetQueryKey({ path }),
      });
      onSaved();
    },
  });

  const error = save.isError
    ? t("agentMailSetupWizard.unavailable")
    : save.data?.status === "key_refused"
      ? t("agentMailSetupWizard.keyRefused")
      : save.data?.status === "no_inboxes"
        ? t("agentMailSetupWizard.noInboxes")
        : null;

  return (
    <div className="flex flex-col gap-4">
      <Typography as="p" variant="body-medium-lighter">
        {t("agentMailSetupWizard.keyInstructions")}
      </Typography>

      <Button
        type="button"
        variant="outlined"
        className="self-start"
        onClick={() => void openExternalUrl(AGENTMAIL_CONSOLE_URL)}
      >
        {t("emailChannelSection.openProvider", { providerName: "AgentMail" })}
      </Button>

      <Input
        label={t("agentMailSetupWizard.keyLabel")}
        type="password"
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
        disabled={save.isPending}
        fullWidth
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      <Button
        type="button"
        className="self-start"
        disabled={!apiKey.trim() || save.isPending}
        onClick={() => save.mutate({ path, body: { apiKey: apiKey.trim() } })}
      >
        {save.isPending
          ? t("agentMailSetupWizard.checking")
          : t("agentMailSetupWizard.continue")}
      </Button>
    </div>
  );
}

/** Which of the key's inboxes becomes the assistant's address. */
function InboxStep({
  assistantId,
  onChangeKey,
}: {
  assistantId: string;
  onChangeKey: () => void;
}) {
  const { t } = useTranslation("channels");
  const queryClient = useQueryClient();
  const [pickedId, setPickedId] = useState("");
  const path = { assistant_id: assistantId };

  const inboxesQuery = useQuery({
    ...integrationsAgentmailInboxesGetOptions({ path }),
    retry: false,
  });
  const connect = useIntegrationsAgentmailConnectPostMutation({
    onSuccess: async ({ status }) => {
      if (status !== "connected") {
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: integrationsAgentmailConfigGetQueryKey({ path }),
        }),
        queryClient.invalidateQueries({
          queryKey: channelsReadinessGetQueryKey({ path }),
        }),
      ]);
    },
  });

  if (inboxesQuery.isPending) {
    return (
      <Typography as="p" variant="body-medium-lighter">
        {t("agentMailSetupWizard.loadingInboxes")}
      </Typography>
    );
  }

  const inboxes = inboxesQuery.data?.inboxes ?? [];
  const inbox =
    inboxes.find(({ inboxId }) => inboxId === pickedId) ?? inboxes[0];
  if (!inbox) {
    return (
      <div className="flex flex-col gap-4">
        <Notice tone="error">
          {inboxesQuery.isError
            ? t("agentMailSetupWizard.unavailable")
            : inboxesQuery.data.status === "key_refused"
              ? t("agentMailSetupWizard.keyRefused")
              : t("agentMailSetupWizard.noInboxes")}
        </Notice>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outlined"
            disabled={inboxesQuery.isFetching}
            onClick={() => void inboxesQuery.refetch()}
          >
            {t("agentMailSetupWizard.tryAgain")}
          </Button>
          <Button type="button" variant="outlined" onClick={onChangeKey}>
            {t("agentMailSetupWizard.changeKey")}
          </Button>
        </div>
      </div>
    );
  }

  const error = connect.isError
    ? t("agentMailSetupWizard.unavailable")
    : connect.data?.status === "key_refused"
      ? t("agentMailSetupWizard.keyRefused")
      : connect.data?.status === "inbox_not_found"
        ? t("agentMailSetupWizard.inboxNotFound")
        : null;

  return (
    <div className="flex flex-col gap-4">
      <Select
        label={t("agentMailSetupWizard.inboxLabel")}
        helperText={t("agentMailSetupWizard.inboxHelper")}
        value={inbox.inboxId}
        options={inboxes.map(({ inboxId, address }) => ({
          value: inboxId,
          label: address,
        }))}
        onChange={setPickedId}
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      <Button
        type="button"
        className="self-start"
        disabled={connect.isPending}
        onClick={() =>
          connect.mutate({ path, body: { inboxId: inbox.inboxId } })
        }
      >
        {connect.isPending
          ? t("agentMailSetupWizard.connecting")
          : t("agentMailSetupWizard.connect")}
      </Button>
    </div>
  );
}
