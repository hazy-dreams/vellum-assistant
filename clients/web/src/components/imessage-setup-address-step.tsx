import { useQuery } from "@tanstack/react-query";

import { canonicalHandle } from "@vellumai/service-contracts/linq";

import { Button, Input, Notice, Typography } from "@vellumai/design-library";
import { Select } from "@vellumai/design-library/components/select";
import { integrationsImessageLinesGetOptions } from "@/generated/daemon/@tanstack/react-query.gen";
import { useTranslation } from "@/i18n";

export interface IMessageSetupAddressStepProps {
  assistantId: string;
  /** The line picked by hand, or empty to use the account's first. */
  line: string;
  address: string;
  onLineChange: (line: string) => void;
  onAddressChange: (address: string) => void;
  onChangeToken: () => void;
  onContinue: () => void;
}

/** Step 2 of `IMessageSetupWizard`: the assistant's line and the owner's address. */
export function IMessageSetupAddressStep({
  assistantId,
  line,
  address,
  onLineChange,
  onAddressChange,
  onChangeToken,
  onContinue,
}: IMessageSetupAddressStepProps) {
  const { t } = useTranslation();
  const linesQuery = useQuery({
    ...integrationsImessageLinesGetOptions({
      path: { assistant_id: assistantId },
    }),
    retry: false,
  });

  if (linesQuery.isPending) {
    return (
      <Typography as="p" variant="body-medium-lighter">
        {t("imessageSetupAddressStep.loadingLine")}
      </Typography>
    );
  }

  const lines = linesQuery.data?.lines ?? [];
  const selectedLine = lines.includes(line) ? line : lines[0];
  if (!selectedLine) {
    return (
      <div className="flex flex-col gap-4">
        <Notice tone="error">
          {linesQuery.isError
            ? t("imessageSetup.linqUnavailable")
            : linesQuery.data.status === "token_refused"
              ? t("imessageSetup.tokenRefused")
              : t("imessageSetup.noLines")}
        </Notice>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outlined"
            disabled={linesQuery.isFetching}
            onClick={() => void linesQuery.refetch()}
          >
            {t("imessageSetup.tryAgain")}
          </Button>
          <Button type="button" variant="outlined" onClick={onChangeToken}>
            {t("imessageSetup.changeToken")}
          </Button>
        </div>
      </div>
    );
  }

  const owner = canonicalHandle(address);
  const invalid =
    address.trim().length > 0 && (!owner || owner === selectedLine);

  return (
    <div className="flex flex-col gap-4">
      {lines.length > 1 ? (
        <Select
          label={t("imessageSetup.lineLabel")}
          value={selectedLine}
          options={lines.map((value) => ({ value, label: value }))}
          onChange={onLineChange}
        />
      ) : (
        <Typography as="p" variant="body-medium-lighter">
          {t("imessageSetupAddressStep.lineFound", { line: selectedLine })}
        </Typography>
      )}

      <Input
        label={t("imessageSetupAddressStep.addressLabel")}
        value={address}
        onChange={(e) => onAddressChange(e.target.value)}
        placeholder="+15555550123"
        helperText={t("imessageSetupAddressStep.addressHelper")}
        errorText={
          invalid ? t("imessageSetupAddressStep.addressInvalid") : undefined
        }
        fullWidth
      />

      <Button
        type="button"
        className="self-start"
        disabled={!owner || invalid}
        onClick={() => {
          onLineChange(selectedLine);
          onAddressChange(owner ?? "");
          onContinue();
        }}
      >
        {t("imessageSetupAddressStep.continue")}
      </Button>
    </div>
  );
}
