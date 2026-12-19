import { useQuery } from "@tanstack/react-query";

import { Typography } from "@vellumai/design-library";
import { integrationsImessageConfigGetOptions } from "@/generated/daemon/@tanstack/react-query.gen";
import { useTranslation } from "@/i18n";

/** What iMessage is connected with. The token is only ever shown as saved. */
export function IMessageConnectionDetails({
  assistantId,
}: {
  assistantId: string;
}) {
  const { t } = useTranslation("channels");
  const { data } = useQuery(
    integrationsImessageConfigGetOptions({
      path: { assistant_id: assistantId },
    }),
  );
  if (!data?.connected) {
    return null;
  }

  const rows = [
    [t("imessageConnectionDetails.line"), data.line],
    [t("imessageConnectionDetails.address"), data.guardianHandle],
    [
      t("imessageConnectionDetails.token"),
      t("imessageConnectionDetails.tokenSaved"),
    ],
  ].filter(([, value]) => value);

  return (
    <dl className="flex flex-col gap-3">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline gap-4">
          <Typography
            asChild
            variant="body-small-default"
            className="w-40 shrink-0 text-[color:var(--content-tertiary)]"
          >
            <dt>{label}</dt>
          </Typography>
          <Typography asChild variant="body-medium-lighter">
            <dd>{value}</dd>
          </Typography>
        </div>
      ))}
    </dl>
  );
}
