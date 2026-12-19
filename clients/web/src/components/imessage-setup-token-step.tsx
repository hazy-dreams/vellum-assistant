import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Input, Notice, Typography } from "@vellumai/design-library";
import {
  channelsReadinessGetQueryKey,
  integrationsImessageConfigGetQueryKey,
  integrationsImessageLinesGetQueryKey,
  useIntegrationsImessageConfigPostMutation,
} from "@/generated/daemon/@tanstack/react-query.gen";
import { useTranslation } from "@/i18n";
import { openExternalUrl } from "@/runtime/browser";

const LINQ_DASHBOARD_URL = "https://dashboard.linqapp.com/api-tooling";

export interface IMessageSetupTokenStepProps {
  assistantId: string;
  onSaved: () => void;
}

/** Step 1 of `IMessageSetupWizard`: a Linq token, checked before it is stored. */
export function IMessageSetupTokenStep({
  assistantId,
  onSaved,
}: IMessageSetupTokenStepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [apiToken, setApiToken] = useState("");
  const path = { assistant_id: assistantId };

  const save = useIntegrationsImessageConfigPostMutation({
    onSuccess: async ({ status }) => {
      if (status !== "saved") {
        return;
      }
      setApiToken("");
      // The address step reads the lines, and a new token can be for another
      // account.
      queryClient.removeQueries({
        queryKey: integrationsImessageLinesGetQueryKey({ path }),
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: integrationsImessageConfigGetQueryKey({ path }),
        }),
        queryClient.invalidateQueries({
          queryKey: channelsReadinessGetQueryKey({ path }),
        }),
      ]);
      onSaved();
    },
  });

  const error = save.isError
    ? t("imessageSetup.linqUnavailable")
    : save.data?.status === "token_refused"
      ? t("imessageSetup.tokenRefused")
      : save.data?.status === "no_lines"
        ? t("imessageSetup.noLines")
        : null;

  return (
    <div className="flex flex-col gap-4">
      <Typography
        as="p"
        variant="body-medium-lighter"
        className="text-[color:var(--content-default)]"
      >
        {t("imessageSetupTokenStep.instructions")}
      </Typography>

      <Button
        type="button"
        variant="outlined"
        className="self-start"
        onClick={() => void openExternalUrl(LINQ_DASHBOARD_URL)}
      >
        {t("imessageSetupTokenStep.openLinq")}
      </Button>

      <Input
        label={t("imessageSetupTokenStep.tokenLabel")}
        type="password"
        value={apiToken}
        onChange={(e) => setApiToken(e.target.value)}
        disabled={save.isPending}
        fullWidth
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      <Button
        type="button"
        className="self-start"
        disabled={!apiToken.trim() || save.isPending}
        onClick={() =>
          save.mutate({ path, body: { apiToken: apiToken.trim() } })
        }
      >
        {save.isPending
          ? t("imessageSetupTokenStep.saving")
          : t("imessageSetupTokenStep.save")}
      </Button>
    </div>
  );
}
