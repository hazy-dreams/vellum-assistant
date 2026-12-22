import { CALL_SITE_COMPACTION_AGENT } from "../api/constants/call-sites.js";
import { CALL_SITE_CATALOG } from "./schemas/call-site-catalog.js";

// Compatibility wrapper for existing usage display imports. Do not define
// labels for configurable call sites here; those belong in CALL_SITE_CATALOG.
const LLM_CALLSITE_LABELS = new Map<string, string>([
  ...CALL_SITE_CATALOG.map(({ id, displayName }) => [id, displayName] as const),
  [CALL_SITE_COMPACTION_AGENT, "Compaction"],
]);

export function getLLMCallSiteLabel(callSite: string): string {
  return LLM_CALLSITE_LABELS.get(callSite) ?? callSite;
}
