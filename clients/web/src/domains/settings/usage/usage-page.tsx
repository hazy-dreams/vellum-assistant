import { useActiveAssistantId } from "@/assistant/use-active-assistant-id";
import { UsageTab } from "@/domains/settings/usage/usage-tab";

export function UsagePage() {
  return <UsageTab assistantId={useActiveAssistantId()} />;
}
