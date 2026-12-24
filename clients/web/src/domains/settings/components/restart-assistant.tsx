import { RotateCcw } from "lucide-react";
import { useState } from "react";

import { lifecycleService } from "@/assistant/lifecycle-service";
import {
  type RemoteRestartOutcome,
  restartRemoteAssistant,
} from "@/domains/settings/restart-remote-assistant";
import { useTranslation } from "@/i18n";
import { isCliWakeableAssistant } from "@/lib/local-mode";
import {
  isLocalModeHostAvailable,
  sleepLocalAssistantHost,
  wakeLocalAssistantHost,
} from "@/runtime/local-mode-host";
import { Button } from "@vellumai/design-library/components/button";
import { ConfirmDialog } from "@vellumai/design-library/components/confirm-dialog";
import { toast } from "@vellumai/design-library/components/toast";

const REMOTE_FAILURE_KEYS = {
  "not-back": "restartAssistant.toastNotBack",
  refused: "restartAssistant.toastFailed",
  "too-old": "restartAssistant.toastTooOld",
  unreachable: "restartAssistant.toastUnreachable",
} as const satisfies Record<Exclude<RemoteRestartOutcome, "back">, string>;

async function restartLocalAssistant(
  assistantId: string,
  failStop: string,
  failStart: string,
): Promise<{ ok: boolean; error?: string }> {
  const sleepResult = await sleepLocalAssistantHost(assistantId);
  if (!sleepResult.ok) {
    return {
      ok: false,
      error: sleepResult.error ?? failStop,
    };
  }
  const wakeResult = await wakeLocalAssistantHost(assistantId);
  if (!wakeResult.ok) {
    return {
      ok: false,
      error: wakeResult.error ?? failStart,
    };
  }
  return { ok: true };
}

export function RestartAssistant({
  assistantId,
  isLocal,
}: {
  assistantId: string;
  isLocal: boolean;
}) {
  const { t } = useTranslation("settings");
  const [restarting, setRestarting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const handleRestart = async () => {
    setConfirmOpen(false);
    setRestarting(true);
    try {
      // The CLI on this machine works even when the gateway is down. From
      // anywhere else, only the assistant itself can start the restart.
      const isCli =
        isLocal &&
        isLocalModeHostAvailable() &&
        isCliWakeableAssistant(assistantId);

      const announceRestarting = () =>
        toast.info(t("restartAssistant.toastRestarting"));
      let failure: string | undefined;
      if (isCli) {
        announceRestarting();
        const result = await restartLocalAssistant(
          assistantId,
          t("restartAssistant.failStop"),
          t("restartAssistant.failStart"),
        );
        if (!result.ok) {
          failure = result.error ?? t("restartAssistant.toastFailed");
        }
      } else {
        const outcome = await restartRemoteAssistant(
          assistantId,
          announceRestarting,
        );
        if (outcome !== "back") {
          failure = t(REMOTE_FAILURE_KEYS[outcome]);
        }
      }

      if (failure === undefined) {
        lifecycleService.triggerReachabilityProbe();
        toast.success(t("restartAssistant.toastBack"));
      } else {
        toast.error(failure);
      }
    } catch {
      toast.error(t("restartAssistant.toastFailed"));
    } finally {
      setRestarting(false);
    }
  };

  return (
    <>
      <Button
        variant="outlined"
        loading={restarting}
        leftIcon={<RotateCcw />}
        onClick={() => setConfirmOpen(true)}
        disabled={restarting}
        className="shrink-0"
      >
        {t("restartAssistant.button")}
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        title={t("restartAssistant.confirmTitle")}
        message={t("restartAssistant.confirmMessage")}
        confirmLabel={t("restartAssistant.confirmLabel")}
        onConfirm={handleRestart}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}
