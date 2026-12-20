import { Tag, type TagTone } from "@vellumai/design-library/components/tag";

import { useTranslation } from "@/i18n";

export type ContactRole = string | null | undefined;

interface ContactTypeBadgeProps {
  role: ContactRole;
  contactType?: string | null;
}

export function ContactTypeBadge({ role, contactType }: ContactTypeBadgeProps) {
  const { t } = useTranslation("contacts");
  const { label, tone } = describeRole(t, role, contactType);
  return <Tag tone={tone}>{label}</Tag>;
}

function describeRole(
  t: ReturnType<typeof useTranslation<"contacts">>["t"],
  role: ContactRole,
  contactType?: string | null,
): {
  label: string;
  tone: TagTone;
} {
  if (role === "guardian") {
    return { label: "Guardian", tone: "positive" };
  }
  if (contactType === "assistant") {
    return { label: t("contact.type.assistant"), tone: "negative" };
  }
  return { label: t("contact.type.human"), tone: "warning" };
}
