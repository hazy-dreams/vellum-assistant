import { EllipsisVertical } from "lucide-react";

import { actionMenuDestructiveClasses } from "@vellumai/design-library/components/action-menu";
import { Button } from "@vellumai/design-library/components/button";
import { ListRow } from "@vellumai/design-library/components/list-row";
import { Menu } from "@vellumai/design-library/components/menu";
import { Tag } from "@vellumai/design-library/components/tag";

import { isLocalRuntimeProvider } from "@/domains/settings/ai/provider-availability";
import { providerConnectionDisplayName } from "@/domains/settings/ai/provider-editor-constants";
import {
  isDefaultProviderId,
  providerRowMeta,
} from "@/domains/settings/ai/provider-row-meta";
import type { ProviderConnection } from "@/generated/daemon/types.gen";
import { useTranslation } from "@/i18n";

interface ProviderRowProps {
  connection: ProviderConnection;
  /** This connection is what the default provider resolves to. */
  isDefault: boolean;
  /** False against assistants that predate the default-provider routes. */
  supportsDefaultProvider: boolean;
  /** The row's panel is currently open in the sidepanel. */
  selected: boolean;
  isSettingDefault: boolean;
  /** Open the connection in the sidepanel editor. */
  onOpen: () => void;
  onSetDefault: () => void;
  onDelete: () => void;
}

/**
 * One row of the Providers section (Figma 7412:133539): display name, a
 * "{models}  •  {auth}" meta line, Default/Local/Custom chips, and a kebab
 * menu with the actions valid for this row. Clicking a row opens the
 * connection in the sidepanel editor.
 */
export function ProviderRow({
  connection,
  isDefault,
  supportsDefaultProvider,
  selected,
  isSettingDefault,
  onOpen,
  onSetDefault,
  onDelete,
}: ProviderRowProps) {
  const { t } = useTranslation("settings");
  const displayName = providerConnectionDisplayName(connection);
  const eligibleForDefault = isDefaultProviderId(connection.provider);
  const meta = providerRowMeta(connection);

  const showSetDefault =
    supportsDefaultProvider && !isDefault && eligibleForDefault;
  // The default provider must always resolve somewhere, so it is not deletable.
  const showDelete = !isDefault;

  return (
    <ListRow
      title={displayName}
      subtitle={meta.length > 0 ? meta : undefined}
      onClick={onOpen}
      showChevron={false}
      selected={selected}
      contentAriaLabel={t("providerRow.openProviderAriaLabel", {
        displayName,
      })}
      trailingInteractive
      trailing={
        <>
          {isDefault ? (
            <Tag tone="info" title={t("providerRow.defaultTagTitle")}>
              {t("providerRow.defaultTag")}
            </Tag>
          ) : null}
          {isLocalRuntimeProvider(connection.provider) ? (
            <Tag tone="neutral" title={t("providerRow.localTagTitle")}>
              {t("providerRow.localTag")}
            </Tag>
          ) : null}
          {connection.provider === "openai-compatible" ? (
            <Tag tone="neutral" title={t("providerRow.customTagTitle")}>
              {t("providerRow.customTag")}
            </Tag>
          ) : null}
          <Menu.Root>
            <Menu.Trigger asChild>
              <Button
                variant="ghost"
                size="compact"
                iconOnly={<EllipsisVertical />}
                aria-label={t("providerRow.actionsAriaLabel", {
                  displayName,
                })}
              />
            </Menu.Trigger>
            <Menu.Content align="end" sideOffset={4}>
              <Menu.Item onSelect={onOpen}>{t("providerRow.edit")}</Menu.Item>
              {showSetDefault ? (
                <Menu.Item disabled={isSettingDefault} onSelect={onSetDefault}>
                  {t("providerRow.setAsDefault")}
                </Menu.Item>
              ) : null}
              {showDelete ? (
                <Menu.Item
                  onSelect={onDelete}
                  className={actionMenuDestructiveClasses.anchored}
                >
                  {t("providerRow.delete")}
                </Menu.Item>
              ) : null}
            </Menu.Content>
          </Menu.Root>
        </>
      }
    />
  );
}
