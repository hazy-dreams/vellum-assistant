import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { type StepperStep } from "@vellumai/design-library";
import { ChannelSetupWizard } from "@/components/channel-setup-wizard";
import { IMessageSetupAddressStep } from "@/components/imessage-setup-address-step";
import { IMessageSetupTextStep } from "@/components/imessage-setup-text-step";
import { IMessageSetupTokenStep } from "@/components/imessage-setup-token-step";
import { integrationsImessageConfigGetOptions } from "@/generated/daemon/@tanstack/react-query.gen";
import { useChannelSetupSteps } from "@/hooks/use-channel-setup-steps";
import { useTranslation } from "@/i18n";

const WIZARD_STEP_IDS = ["token", "address", "text"] as const;
type StepId = (typeof WIZARD_STEP_IDS)[number];

export interface IMessageSetupWizardProps {
  /** Assistant the setup panel was opened for. */
  assistantId: string;
  /** Called once the owner's chat is connected. */
  onConnected?: () => void;
}

/**
 * Guided setup for iMessage over Linq: the token, the owner's address, then
 * the first text, which is how the assistant finds the chat.
 *
 * A token that is already stored is not asked for again, so setup can be
 * finished in a later sitting.
 */
export function IMessageSetupWizard(props: IMessageSetupWizardProps) {
  const configQuery = useQuery(
    integrationsImessageConfigGetOptions({
      path: { assistant_id: props.assistantId },
    }),
  );
  if (configQuery.isPending) {
    return null;
  }
  return (
    <IMessageSetupSteps
      {...props}
      initialStep={configQuery.data?.hasToken ? "address" : "token"}
    />
  );
}

function IMessageSetupSteps({
  assistantId,
  onConnected,
  initialStep,
}: IMessageSetupWizardProps & { initialStep: StepId }) {
  const { t } = useTranslation();
  const steps: StepperStep[] = useMemo(
    () => [
      { id: "token", label: t("imessageSetupWizard.stepToken") },
      { id: "address", label: t("imessageSetupWizard.stepAddress") },
      { id: "text", label: t("imessageSetupWizard.stepText") },
    ],
    [t],
  );
  const { stepId, stepIndex, goTo, onStepSelect } = useChannelSetupSteps(
    WIZARD_STEP_IDS,
    initialStep,
  );
  const [line, setLine] = useState("");
  const [address, setAddress] = useState("");

  return (
    <ChannelSetupWizard
      channelLabel="iMessage"
      steps={steps}
      stepIndex={stepIndex}
      onStepSelect={onStepSelect}
    >
      {stepId === "token" && (
        <IMessageSetupTokenStep
          assistantId={assistantId}
          onSaved={() => goTo("address")}
        />
      )}

      {stepId === "address" && (
        <IMessageSetupAddressStep
          assistantId={assistantId}
          line={line}
          address={address}
          onLineChange={setLine}
          onAddressChange={setAddress}
          onChangeToken={() => goTo("token")}
          onContinue={() => goTo("text")}
        />
      )}

      {stepId === "text" && (
        <IMessageSetupTextStep
          assistantId={assistantId}
          line={line}
          address={address}
          onConnected={onConnected}
        />
      )}
    </ChannelSetupWizard>
  );
}
