import { useQueryClient } from "@tanstack/react-query";
import { HardDrive } from "lucide-react";
import { useCallback } from "react";

import { useActiveAssistantId } from "@/assistant/use-active-assistant-id";
import { PlatformLoginNotice } from "@/components/platform-login-notice";
import { AssistantBackups } from "@/domains/settings/components/assistant-backups";
import { BackupSchedule } from "@/domains/settings/components/backup-schedule";
import { backupStatusGetQueryKey } from "@/generated/daemon/@tanstack/react-query.gen";
import { usePlatformGate } from "@/hooks/use-platform-gate";
import { useTranslation } from "@/i18n";

const CARD =
  "rounded-lg border border-[var(--border-base)] px-4 py-3 dark:border-[var(--border-base)]";

export function BackupsPanel() {
  const { t } = useTranslation("settings");
  const assistantId = useActiveAssistantId();
  const queryClient = useQueryClient();
  // "gated" is a self-hosted assistant, which keeps its own backups and needs
  // no platform account. The platform backs up the assistants it hosts.
  const platformGate = usePlatformGate({ platformHostedOnly: true });

  const refreshStatus = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: backupStatusGetQueryKey({
        path: { assistant_id: assistantId },
      }),
    });
  }, [assistantId, queryClient]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--surface-base)]">
          <HardDrive className="h-5 w-5 text-[var(--content-secondary)]" />
        </div>
        <div>
          <h2 className="text-title-small text-[var(--content-default)]">
            {t("backupsPanel.title")}
          </h2>
          <p className="text-body-medium-lighter text-[var(--content-tertiary)]">
            {t("backupsPanel.subtitle")}
          </p>
        </div>
      </div>

      {platformGate === "gated" && (
        <div className={CARD}>
          <BackupSchedule key={assistantId} assistantId={assistantId} />
        </div>
      )}
      {platformGate === "disabled" ? (
        <PlatformLoginNotice>
          {t("backupsPanel.loginNotice")}
        </PlatformLoginNotice>
      ) : (
        <div className={CARD}>
          <AssistantBackups
            assistantId={assistantId}
            onBackupCreated={refreshStatus}
          />
        </div>
      )}
    </div>
  );
}
