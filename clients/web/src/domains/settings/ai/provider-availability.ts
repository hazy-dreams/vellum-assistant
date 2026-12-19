import { MODELS_BY_PROVIDER } from "@/assistant/llm-model-catalog";
import { useActiveAssistantIsSelfHosted } from "@/hooks/use-platform-gate";

import {
  CHATGPT_CONNECTION_PROVIDER,
  CLAUDE_AGENT_SDK_PROVIDER,
  INFERENCE_PROVIDERS,
  OPENAI_COMPATIBLE_PROVIDER,
} from "@/domains/settings/ai/constants";
import { CONNECTION_PROVIDERS } from "@/domains/settings/ai/provider-editor-constants";

import type {
  ConnectionProvider,
  ProviderConnection,
} from "@/generated/daemon/types.gen";

/**
 * Providers whose runtime lives on the user's own machine, so a
 * platform-hosted assistant has nothing to reach. Pickers keep listing them
 * and disable the row instead of dropping it: an absent row reads as "not
 * supported yet" rather than "not applicable to this assistant".
 */
const LOCAL_ONLY_PROVIDERS = new Set<string>([
  "ollama",
  CLAUDE_AGENT_SDK_PROVIDER,
]);

/** Every provider the model catalog knows, in catalog order. */
export const CATALOG_PROVIDERS = Object.keys(MODELS_BY_PROVIDER) as Array<
  keyof typeof MODELS_BY_PROVIDER
>;

export function isLocalRuntimeProvider(provider: string): boolean {
  return LOCAL_ONLY_PROVIDERS.has(provider);
}

export function isProviderSelectableForAssistant(
  provider: string,
  activeAssistantIsSelfHosted: boolean,
): boolean {
  return !isLocalRuntimeProvider(provider) || activeAssistantIsSelfHosted;
}

export function selectableInferenceProvidersForAssistant(
  activeAssistantIsSelfHosted: boolean,
): Array<(typeof INFERENCE_PROVIDERS)[number]> {
  return INFERENCE_PROVIDERS.filter((provider) =>
    isProviderSelectableForAssistant(provider, activeAssistantIsSelfHosted),
  );
}

export function selectableConnectionProvidersForAssistant(
  activeAssistantIsSelfHosted: boolean,
): ConnectionProvider[] {
  return CONNECTION_PROVIDERS.filter((provider) =>
    isProviderSelectableForAssistant(provider, activeAssistantIsSelfHosted),
  );
}

/**
 * Inference providers the active assistant can dispatch through. Picker
 * option lists offer the full catalog (see `useProviderPickerAvailability`);
 * this narrower set is for choosing a default, which must land on a provider
 * the assistant can actually use.
 */
export function useSelectableInferenceProviders(): Array<
  (typeof INFERENCE_PROVIDERS)[number]
> {
  const activeAssistantIsSelfHosted = useActiveAssistantIsSelfHosted();
  return selectableInferenceProvidersForAssistant(activeAssistantIsSelfHosted);
}

/** Connection providers the active assistant can connect, for defaulting. */
export function useSelectableConnectionProviders(): ConnectionProvider[] {
  const activeAssistantIsSelfHosted = useActiveAssistantIsSelfHosted();
  return selectableConnectionProvidersForAssistant(activeAssistantIsSelfHosted);
}

/**
 * Profile providers a set of connections can dispatch through, in
 * canonical picker order. A connection backs its own `provider`.
 */
export function providersServedByConnections(
  connections: ProviderConnection[],
): ConnectionProvider[] {
  const served = [
    ...new Set<ConnectionProvider>(
      connections.map((connection) => connection.provider),
    ),
  ];
  // Canonical picker order; a provider absent from the catalog order (a
  // connection for a provider this app version doesn't list) is appended so
  // version drift never hides a served provider.
  const ordered: ConnectionProvider[] = [];
  // The subscription identity sits with the other first-class routes rather
  // than in the version-drift bucket at the end.
  if (served.includes(CHATGPT_CONNECTION_PROVIDER)) {
    ordered.push(CHATGPT_CONNECTION_PROVIDER);
  }
  ordered.push(
    ...CONNECTION_PROVIDERS.filter((provider) => served.includes(provider)),
    ...served.filter(
      (provider) =>
        provider !== CHATGPT_CONNECTION_PROVIDER &&
        !CONNECTION_PROVIDERS.includes(provider),
    ),
  );
  return ordered;
}

/**
 * Providers a set of connections cannot dispatch through yet, in canonical
 * picker order. These are offered as "connect me" entries: picking one leads
 * to the provider-create flow rather than binding a profile to a route the
 * daemon can't serve.
 *
 * `openai-compatible` is excluded: a custom endpoint has no identity until
 * the user names it and supplies a base URL, so it is reached through the
 * picker's dedicated create entry instead.
 */
export function unconnectedProviders(
  connections: ProviderConnection[],
): ConnectionProvider[] {
  const served = new Set<ConnectionProvider>(
    connections.map((connection) => connection.provider),
  );
  return CONNECTION_PROVIDERS.filter(
    (provider) =>
      provider !== OPENAI_COMPATIBLE_PROVIDER && !served.has(provider),
  );
}

// ---------------------------------------------------------------------------
// Per-entry picker entries
// ---------------------------------------------------------------------------

/**
 * Picker-value encoding for one connection (entry) presented as its own
 * provider-like row: `<provider>::<connection name>`. Every openai-compatible
 * endpoint is a named entry; a catalog provider expands into named entries
 * only when it has more than one connection (a single-key user never sees
 * entry naming). The `::` separator cannot collide with provider ids, which
 * contain no colons.
 */
const ENTRY_PICKER_SEPARATOR = "::";

export function entryPickerValue(
  provider: string,
  connectionName: string,
): string {
  return `${provider}${ENTRY_PICKER_SEPARATOR}${connectionName}`;
}

/** The provider and entry name inside a picker value, or null for plain
 * provider ids. */
export function parseEntryPickerValue(
  value: string,
): { provider: ConnectionProvider; connectionName: string } | null {
  const index = value.indexOf(ENTRY_PICKER_SEPARATOR);
  if (index <= 0) {
    return null;
  }
  return {
    provider: value.slice(0, index) as ConnectionProvider,
    connectionName: value.slice(index + ENTRY_PICKER_SEPARATOR.length),
  };
}

const ROUTING_IDENTITY_KINDS = new Set<string>([
  CLAUDE_AGENT_SDK_PROVIDER,
  CHATGPT_CONNECTION_PROVIDER,
]);

/**
 * Catalog kinds with two or more connections of that same kind. These expand
 * into per-entry picker rows so a profile can name WHICH key it uses. The
 * identity rows (claude-agent-sdk/chatgpt) never expand, being canonical singletons,
 * and openai-compatible always expands regardless of count.
 */
export function multiEntryProviderKinds(
  connections: ProviderConnection[],
): Set<ConnectionProvider> {
  const counts = new Map<ConnectionProvider, number>();
  for (const c of connections) {
    if (
      ROUTING_IDENTITY_KINDS.has(c.provider) ||
      c.provider === OPENAI_COMPATIBLE_PROVIDER
    ) {
      continue;
    }
    counts.set(c.provider, (counts.get(c.provider) ?? 0) + 1);
  }
  return new Set(
    [...counts.entries()].filter(([, n]) => n >= 2).map(([p]) => p),
  );
}

/**
 * Provider dropdown entries with multi-entry kinds expanded per connection:
 * a single-connection catalog provider is one entry keyed by its id; each
 * openai-compatible connection is its own entry; a catalog provider with two
 * or more connections keeps its bare id row (the kind's default entry) and
 * adds one row per named entry, labeled by the entry's label (falling back
 * to its name).
 */
export function expandEndpointEntries(
  providers: readonly ConnectionProvider[],
  connections: ProviderConnection[],
  labelFor: (provider: ConnectionProvider) => string,
  // User-facing copy is caller-supplied so it can come from the locale
  // catalog; the fallback keeps the pure helper usable in tests.
  defaultEntryMetaLabel = "Default",
): { value: string; label: string; meta?: string }[] {
  const multiEntryKinds = multiEntryProviderKinds(connections);
  const entries: { value: string; label: string; meta?: string }[] = [];
  for (const provider of providers) {
    if (provider === OPENAI_COMPATIBLE_PROVIDER) {
      for (const c of connections) {
        if (c.provider !== OPENAI_COMPATIBLE_PROVIDER) {
          continue;
        }
        entries.push({
          value: entryPickerValue(provider, c.name),
          label: c.label && c.label.trim() !== "" ? c.label : c.name,
          meta: "Custom",
        });
      }
      continue;
    }
    if (!multiEntryKinds.has(provider)) {
      entries.push({ value: provider, label: labelFor(provider) });
      continue;
    }
    // The bare id row stays selectable: it means "the kind's default
    // entry", which is how unbound profiles dispatch.
    entries.push({
      value: provider,
      label: labelFor(provider),
      meta: defaultEntryMetaLabel,
    });
    for (const c of connections) {
      if (c.provider !== provider) {
        continue;
      }
      entries.push({
        value: entryPickerValue(provider, c.name),
        label: c.label && c.label.trim() !== "" ? c.label : c.name,
        meta: labelFor(provider),
      });
    }
  }
  return entries;
}
