import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { backupStatusGetOptions } from "@/generated/daemon/@tanstack/react-query.gen";
import {
  backupDisablePost,
  backupEnablePost,
} from "@/generated/daemon/sdk.gen";
import type { BackupStatusGetResponse } from "@/generated/daemon/types.gen";
import { formatBackupTime } from "@/domains/settings/utils/format-backup-time";
import { useTranslation } from "@/i18n";
import { Notice } from "@vellumai/design-library/components/notice";
import { toast } from "@vellumai/design-library/components/toast";
import { Toggle } from "@vellumai/design-library/components/toggle";

/** Automatic backups of a self-hosted assistant: on or off, last run, next run. */
export function BackupSchedule({ assistantId }: { assistantId: string }) {
  const { t } = useTranslation("settings");
  const path = { assistant_id: assistantId };
  const status = useQuery(backupStatusGetOptions({ path }));
  const setEnabled = useMutation({
    mutationFn: async (enabled: boolean) => {
      if (enabled) {
        await backupEnablePost({ path, body: {}, throwOnError: true });
      } else {
        await backupDisablePost({ path, throwOnError: true });
      }
      await status.refetch();
    },
    onError: () => {
      toast.error(t("backupSchedule.saveFailedToast"));
    },
  });

  if (status.isPending) {
    return (
      <Loader2 className="h-4 w-4 animate-spin text-[var(--content-tertiary)]" />
    );
  }
  if (!status.data) {
    return <Notice tone="error">{t("backupSchedule.loadFailed")}</Notice>;
  }

  const { enabled, intervalHours, retention, lastRunAt } = status.data;
  return (
    <div className="space-y-3">
      <Toggle
        checked={enabled}
        disabled={setEnabled.isPending}
        onChange={(next) => setEnabled.mutate(next)}
        label={t("backupSchedule.toggleLabel")}
        helperText={t("backupSchedule.toggleHelper", {
          hours: intervalHours,
          count: retention,
        })}
      />
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body-medium-lighter">
        <dt className="text-[var(--content-secondary)]">
          {t("backupSchedule.lastRun")}
        </dt>
        <dd className="text-[var(--content-default)]">
          {lastRunAt ? formatBackupTime(lastRunAt) : t("backupSchedule.never")}
        </dd>
        <dt className="text-[var(--content-secondary)]">
          {t("backupSchedule.nextRun")}
        </dt>
        <dd className="text-[var(--content-default)]">
          <NextRun status={status.data} asOf={status.dataUpdatedAt} />
        </dd>
      </dl>
    </div>
  );
}

function NextRun({
  status,
  asOf,
}: {
  status: BackupStatusGetResponse;
  asOf: number;
}) {
  const { t } = useTranslation("settings");
  if (!status.enabled) {
    return t("backupSchedule.off");
  }
  // A due backup starts at the job's next check, which is every few minutes.
  if (!status.nextRunAt || Date.parse(status.nextRunAt) <= asOf) {
    return t("backupSchedule.soon");
  }
  return formatBackupTime(status.nextRunAt);
}
