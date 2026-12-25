import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { backupStatusGetOptions } from "@/generated/daemon/@tanstack/react-query.gen";
import { configPatch } from "@/generated/daemon/sdk.gen";
import type { BackupStatusGetResponse } from "@/generated/daemon/types.gen";
import { formatBackupTime } from "@/domains/settings/utils/format-backup-time";
import { useTranslation } from "@/i18n";
import { Notice } from "@vellumai/design-library/components/notice";
import { Select } from "@vellumai/design-library/components/select";
import { toast } from "@vellumai/design-library/components/toast";
import { Toggle } from "@vellumai/design-library/components/toggle";

const KEEP_CHOICES = [1, 2, 3, 5, 7, 14, 30];

/** Automatic backups of a self-hosted assistant: on or off, how many to keep, last run, next run. */
export function BackupSchedule({ assistantId }: { assistantId: string }) {
  const { t } = useTranslation("settings");
  const path = { assistant_id: assistantId };
  const status = useQuery(backupStatusGetOptions({ path }));
  const save = useMutation({
    mutationFn: async (backup: { enabled?: boolean; retention?: number }) => {
      await configPatch({ path, body: { backup }, throwOnError: true });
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
  // The setting can hold any number, so the current one is always offered.
  const keepChoices = [...new Set([...KEEP_CHOICES, retention])].sort(
    (a, b) => a - b,
  );
  return (
    <div className="space-y-3">
      <Toggle
        checked={enabled}
        disabled={save.isPending}
        onChange={(enabled) => save.mutate({ enabled })}
        label={t("backupSchedule.toggleLabel")}
        helperText={t("backupSchedule.toggleHelper", { hours: intervalHours })}
      />
      <div className="max-w-xs">
        <Select
          label={t("backupSchedule.keepLabel")}
          helperText={t("backupSchedule.keepHelper")}
          value={String(retention)}
          options={keepChoices.map((count) => ({
            value: String(count),
            label: String(count),
          }))}
          disabled={save.isPending}
          onChange={(count) => save.mutate({ retention: Number(count) })}
        />
      </div>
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
