import type { ReactNode } from "react";

import { Select } from "@vellumai/design-library/components/select";
import { Toggle } from "@vellumai/design-library/components/toggle";

import { useTranslation } from "@/i18n";

import {
  catalogEnabledFlags,
  getDefaultModelForProvider,
  getModelsForProvider,
  getVisibleModelsForProvider,
  PROVIDER_DISPLAY_NAMES,
} from "@/assistant/llm-model-catalog";
import { useAssistantFeatureFlagStore } from "@/stores/assistant-feature-flag-store";
import type {
  CallSiteOverrideDraft,
  ProviderConnection,
} from "@/generated/daemon/types.gen";

import {
  CHATGPT_CONNECTION_PROVIDER,
  CLAUDE_AGENT_SDK_PROVIDER,
  INFERENCE_PROVIDERS,
  isInferenceProvider,
  isSubscriptionProvider,
} from "@/domains/settings/ai/constants";
import {
  CUSTOM_SENTINEL,
  isDraftActive,
} from "@/domains/settings/ai/call-site-helpers";
import { useSelectableInferenceProviders } from "@/domains/settings/ai/provider-availability";
import { useProviderPickerAvailability } from "@/domains/settings/ai/provider-picker-availability";
import { claudeModelOptions, findClaudeModel } from "./claude-model-options";
import { SubscriptionModelDiscoveryStatus } from "./subscription-model-discovery-status";
import { useChatgptModels } from "./use-chatgpt-models";
import { useClaudeModels } from "./use-claude-models";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ProfileOption {
  value: string;
  label: string;
}

type PickableProvider =
  | (typeof INFERENCE_PROVIDERS)[number]
  | typeof CHATGPT_CONNECTION_PROVIDER;

export interface CallSiteOverrideRowProps {
  assistantId: string;
  id: string;
  displayName: string;
  description?: string;
  defaultProfileLabel: string | null;
  draft: CallSiteOverrideDraft | null;
  profileOptions: ProfileOption[];
  /**
   * All provider connections. The ChatGPT subscription is offered as a
   * provider only when one of them holds it.
   */
  connections?: ProviderConnection[];
  onDraftChange: (id: string, draft: CallSiteOverrideDraft | null) => void;
  onToggle: (id: string, on: boolean) => void;
}

// ---------------------------------------------------------------------------
// CallSiteOverrideRow
// ---------------------------------------------------------------------------

export function CallSiteOverrideRow({
  assistantId,
  id,
  displayName,
  description,
  defaultProfileLabel,
  draft,
  profileOptions,
  connections,
  onDraftChange,
  onToggle,
}: CallSiteOverrideRowProps) {
  const { t } = useTranslation("settings");
  const catalogFlags = catalogEnabledFlags({
    hostedInference: useAssistantFeatureFlagStore.use.vellumHostedInference(),
  });
  const overrideOn = isDraftActive(draft);

  const profileVal = (() => {
    if (!draft || !overrideOn) {
      return "";
    }
    if (draft.provider || draft.model) {
      return CUSTOM_SENTINEL;
    }
    return draft.profile ?? "";
  })();

  const isCustom = profileVal === CUSTOM_SENTINEL;
  const selectableInferenceProviders = useSelectableInferenceProviders();
  const providerAvailability = useProviderPickerAvailability();
  // The chatgpt identity joins the picker when the workspace holds the
  // subscription row (provider "chatgpt"; only daemons that understand the
  // identity return that shape). Migration 144 also writes chatgpt drafts,
  // so the row must represent the value even without the subscription: the
  // unavailable-pin branch below covers that.
  const hasSubscription = (connections ?? []).some(
    (c) => c.provider === CHATGPT_CONNECTION_PROVIDER,
  );
  // The full catalog is offered; a provider this assistant cannot reach is
  // disabled with the reason rather than dropped. A new pin still has to be
  // dispatchable, so the default comes from the selectable set.
  const pickableProviders: PickableProvider[] = [
    ...INFERENCE_PROVIDERS,
    ...(hasSubscription ? ([CHATGPT_CONNECTION_PROVIDER] as const) : []),
  ];
  const defaultProvider =
    selectableInferenceProviders[0] ?? INFERENCE_PROVIDERS[0];
  // Show what is actually pinned, even when this assistant cannot select it.
  // Substituting a selectable provider for display would show one thing while
  // saving another, and picking the shown value could not repair it: it is
  // already the value, so the change never fires.
  //
  // `LlmProvider` is wider than the picker's domain (it also carries the
  // `openai-compatible` and `vellum` routing sentinels), so a pin outside
  // the pickable set still falls back rather than being offered as a row
  // the picker cannot represent. The `chatgpt` identity is pickable and
  // renders as itself.
  const draftProvider = draft?.provider;
  const storedProvider: PickableProvider | undefined = isInferenceProvider(
    draftProvider,
  )
    ? draftProvider
    : draftProvider === CHATGPT_CONNECTION_PROVIDER
      ? CHATGPT_CONNECTION_PROVIDER
      : undefined;
  const storedProviderIsOffered =
    storedProvider !== undefined &&
    pickableProviders.some((p) => p === storedProvider);
  const currentProvider = storedProvider ?? defaultProvider;
  const claudeModels = useClaudeModels(
    assistantId,
    isCustom && currentProvider === CLAUDE_AGENT_SDK_PROVIDER,
  );
  const chatgptModels = useChatgptModels(
    assistantId,
    isCustom && currentProvider === CHATGPT_CONNECTION_PROVIDER,
  );
  const availableModels: readonly { id: string; displayName: string }[] =
    currentProvider === CLAUDE_AGENT_SDK_PROVIDER
      ? claudeModels.models
      : currentProvider === CHATGPT_CONNECTION_PROVIDER
        ? chatgptModels.models
        : getVisibleModelsForProvider(currentProvider, catalogFlags);
  const storedModel = typeof draft?.model === "string" ? draft.model : "";
  // A stored pin outside the offered set stays visible, so the trigger never
  // goes blank while the pin is still saved. A subscription's list is live and
  // may not have loaded, so only a catalog pin is marked unavailable; the
  // discovery status reports a subscription model that is no longer listed.
  const storedDisplayName = isSubscriptionProvider(currentProvider)
    ? storedModel
    : t("callSiteOverridesRow.unavailableOption", {
        name:
          getModelsForProvider(currentProvider).find(
            (m) => m.id === storedModel,
          )?.displayName ?? storedModel,
      });
  const modelOptions = claudeModelOptions(availableModels, {
    id: storedModel,
    displayName: storedDisplayName,
  }).map((m) => ({ value: m.id, label: m.displayName }));
  const hasModelError = !!draft?.provider && !draft?.model;
  const providerOptions: {
    value: PickableProvider;
    label: string;
    disabled?: boolean;
    tooltip?: ReactNode;
    suffix?: ReactNode;
  }[] = [
    ...pickableProviders.map((p) => ({
      value: p,
      label: PROVIDER_DISPLAY_NAMES[p] ?? p,
      ...providerAvailability(p),
    })),
    // Keeps the trigger honest and gives the user a way out: the row
    // renders its real pin, and choosing any other provider is a genuine
    // change that fires.
    ...(storedProvider && !storedProviderIsOffered
      ? [
          {
            value: storedProvider,
            label: t("callSiteOverridesRow.unavailableOption", {
              name: PROVIDER_DISPLAY_NAMES[storedProvider] ?? storedProvider,
            }),
          },
        ]
      : []),
  ];

  function handleProfilePickerChange(val: string) {
    if (val === CUSTOM_SENTINEL) {
      const defaultModel = getDefaultModelForProvider(defaultProvider) ?? "";
      onDraftChange(id, {
        profile: null,
        provider: defaultProvider,
        model: defaultModel,
      });
    } else if (val === "") {
      onDraftChange(id, null);
    } else {
      onDraftChange(id, { profile: val, provider: null, model: null });
    }
  }

  function handleProviderChange(provider: PickableProvider) {
    const defaultModel = getDefaultModelForProvider(provider) ?? "";
    onDraftChange(id, {
      ...(draft ?? {}),
      profile: null,
      provider,
      model: defaultModel,
    });
  }

  function handleModelChange(model: string) {
    onDraftChange(id, { ...(draft ?? {}), model });
  }

  return (
    <div className="rounded-lg border border-[var(--border-base)] bg-[var(--surface-overlay)] p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {/* typography: off-scale — call-site name uses medium weight for visual hierarchy within card */}
          <p className="text-body-medium-default font-medium text-[var(--content-default)]">
            {displayName}
          </p>
          {description && (
            <p className="mt-0.5 text-body-small-default text-[var(--content-tertiary)]">
              {description}
              {defaultProfileLabel && (
                <span className="ml-1.5 text-body-small-default text-[var(--content-tertiary)] opacity-60">
                  {t("callSiteOverridesRow.defaultProfileSuffix", {
                    label: defaultProfileLabel,
                  })}
                </span>
              )}
            </p>
          )}
        </div>
        <Toggle
          checked={overrideOn}
          onChange={(on) => onToggle(id, on)}
          aria-label={t("callSiteOverridesRow.overrideAriaLabel", {
            displayName,
          })}
          className="shrink-0"
        />
      </div>

      {overrideOn && (
        <div className="mt-3">
          <Select
            value={profileVal}
            onChange={handleProfilePickerChange}
            options={profileOptions}
            className="w-44"
            menuMinWidth={280}
            menuAlign="start"
          />
        </div>
      )}

      {/* Custom provider + model pickers */}
      {overrideOn && isCustom && (
        <div className="mt-3 space-y-2 border-t border-[var(--border-base)] pt-3">
          <div className="flex gap-2">
            <div className="flex-1">
              <label className="mb-1 block text-body-small-default text-[var(--content-tertiary)]">
                {t("callSiteOverridesRow.providerLabel")}
              </label>
              <Select
                value={currentProvider ?? ""}
                onChange={handleProviderChange}
                options={providerOptions}
              />
            </div>
            <div className="flex-1">
              <label className="mb-1 block text-body-small-default text-[var(--content-tertiary)]">
                {t("callSiteOverridesRow.modelLabel")}
              </label>
              <Select
                value={draft?.model ?? ""}
                onChange={handleModelChange}
                options={modelOptions}
              />
            </div>
          </div>
          {currentProvider === CLAUDE_AGENT_SDK_PROVIDER && (
            <SubscriptionModelDiscoveryStatus
              discovery={claudeModels}
              copy="claudeModelDiscovery"
              selectedModel={storedModel}
              isListed={(models, id) =>
                findClaudeModel(models, id) !== undefined
              }
            />
          )}
          {currentProvider === CHATGPT_CONNECTION_PROVIDER && (
            <SubscriptionModelDiscoveryStatus
              discovery={chatgptModels}
              copy="chatgptModelDiscovery"
              selectedModel={storedModel}
            />
          )}
          {hasModelError && (
            <p className="text-body-small-default text-[var(--system-negative-strong)]">
              {t("callSiteOverridesRow.pickModelError")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
