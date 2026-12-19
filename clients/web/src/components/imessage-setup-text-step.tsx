import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button, Notice, Typography } from "@vellumai/design-library";
import {
  channelsReadinessGetQueryKey,
  integrationsImessageConfigGetQueryKey,
} from "@/generated/daemon/@tanstack/react-query.gen";
import { integrationsImessageConnectPost } from "@/generated/daemon/sdk.gen";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { Trans, useTranslation } from "@/i18n";

const CHECK_INTERVAL_MS = 3000;

export interface IMessageSetupTextStepProps {
  assistantId: string;
  line: string;
  address: string;
  onConnected?: () => void;
}

/**
 * Step 3 of `IMessageSetupWizard`: the owner texts the line, and the chat that
 * creates is the one the assistant connects to.
 *
 * Connecting is a query because it is asked over and over until the text
 * arrives, and the route is safe to repeat.
 */
export function IMessageSetupTextStep({
  assistantId,
  line,
  address,
  onConnected,
}: IMessageSetupTextStepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { copy, copied } = useCopyToClipboard({
    errorMessage: t("imessageSetupTextStep.copyError"),
  });
  const path = { assistant_id: assistantId };

  const connect = useQuery({
    queryKey: ["imessage-connect", assistantId, line, address],
    queryFn: async ({ signal }) => {
      const { data } = await integrationsImessageConnectPost({
        path,
        body: { line, guardianHandle: address },
        signal,
        throwOnError: true,
      });
      if (data.status === "connected") {
        void queryClient.invalidateQueries({
          queryKey: integrationsImessageConfigGetQueryKey({ path }),
        });
        void queryClient.invalidateQueries({
          queryKey: channelsReadinessGetQueryKey({ path }),
        });
        onConnected?.();
      }
      return data;
    },
    refetchInterval: ({ state }) =>
      state.status === "success" && isWaiting(state.data?.status)
        ? CHECK_INTERVAL_MS
        : false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
  });
  const status = connect.data?.status;

  if (status === "connected") {
    return (
      <Notice tone="success" title={t("imessageSetupTextStep.connectedTitle")}>
        {t("imessageSetupTextStep.connectedBody", { line })}
      </Notice>
    );
  }

  const error = connect.isError
    ? t("imessageSetupTextStep.failed")
    : status === "token_refused"
      ? t("imessageSetup.tokenRefused")
      : status === "address_in_use"
        ? t("imessageSetupTextStep.addressInUse")
        : status === "invalid_address"
          ? t("imessageSetupAddressStep.addressInvalid")
          : null;

  return (
    <div className="flex flex-col gap-4">
      <Typography
        as="p"
        variant="body-medium-lighter"
        className="text-[color:var(--content-default)]"
      >
        <Trans
          i18nKey="imessageSetupTextStep.instructions"
          values={{ line, address }}
          components={{ strong: <strong /> }}
        />
      </Typography>

      <Button
        type="button"
        variant="outlined"
        className="self-start"
        onClick={() => copy(line)}
      >
        {copied
          ? t("imessageSetupTextStep.copied")
          : t("imessageSetupTextStep.copyLine")}
      </Button>

      {error ? (
        <>
          <Notice tone="error">{error}</Notice>
          <Button
            type="button"
            className="self-start"
            disabled={connect.isFetching}
            onClick={() => void connect.refetch()}
          >
            {t("imessageSetup.tryAgain")}
          </Button>
        </>
      ) : status === "not_imessage" ? (
        <Notice tone="warning">{t("imessageSetupTextStep.notImessage")}</Notice>
      ) : (
        <Notice tone="info">{t("imessageSetupTextStep.waiting")}</Notice>
      )}
    </div>
  );
}

function isWaiting(status: string | undefined): boolean {
  return status === "waiting_for_text" || status === "not_imessage";
}
