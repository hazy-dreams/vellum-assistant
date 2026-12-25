/**
 * A pinned provider this assistant cannot select must still be shown as the
 * pin, not swapped for a selectable one.
 *
 * Displaying a fallback while storing something else would be wrong on its
 * own, and `Select` gives it teeth: it reports changes rather than clicks, so
 * re-picking the shown provider is a no-op and the mismatch survives into a
 * save of the wrong provider.
 */

import { afterEach, describe, expect, mock, test } from "bun:test";

import { cleanup, fireEvent, render } from "@testing-library/react";

let selfHosted = false;

mock.module("@/hooks/use-platform-gate", () => ({
  usePlatformGate: () => "full",
  useActiveAssistantIsSelfHosted: () => selfHosted,
}));

const discovery = (models: { id: string; displayName: string }[]) => ({
  models,
  status: "ready",
  isRefreshing: false,
  isStale: false,
  fetchedAt: "2026-01-01T00:00:00.000Z",
  error: null,
  refresh: async () => {},
});
const lookups: string[] = [];

mock.module("./use-chatgpt-models", () => ({
  useChatgptModels: (_assistantId: string, enabled: boolean) => {
    if (enabled) {
      lookups.push("chatgpt");
    }
    return discovery(
      enabled ? [{ id: "gpt-future", displayName: "GPT Future" }] : [],
    );
  },
}));
mock.module("./use-claude-models", () => ({
  useClaudeModels: (_assistantId: string, enabled: boolean) => {
    if (enabled) {
      lookups.push("claude");
    }
    return discovery(
      enabled ? [{ id: "claude-future", displayName: "Claude Future" }] : [],
    );
  },
}));

const { CallSiteOverrideRow } =
  await import("@/domains/settings/ai/call-site-overrides-row");

const drafts: unknown[] = [];

function renderRow(
  draft: Record<string, unknown> | null,
  connections?: Record<string, unknown>[],
) {
  return render(
    <CallSiteOverrideRow
      assistantId="assistant-1"
      id="workflowLeaf"
      displayName="Workflow Leaf"
      defaultProfileLabel="Balanced"
      draft={draft as never}
      profileOptions={[{ value: "balanced", label: "Balanced" }] as never}
      connections={connections as never}
      onDraftChange={(_id, next) => {
        drafts.push(next);
      }}
      onToggle={() => {}}
    />,
  );
}

function triggerLabels(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('button[role="combobox"]'),
  ).map((t) => t.textContent?.trim() ?? "");
}

/**
 * The row renders three pickers in order: profile, provider, model. Index,
 * not text, because the provider trigger's text is the thing under test.
 */
function providerTrigger(): HTMLElement {
  const triggers = document.querySelectorAll<HTMLElement>(
    'button[role="combobox"]',
  );
  const el = triggers[1];
  if (!el) {
    throw new Error(
      `expected a provider trigger, saw ${triggers.length} comboboxes`,
    );
  }
  return el;
}

function optionLabels(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]'),
  ).map((o) => o.textContent?.trim() ?? "");
}

afterEach(() => {
  cleanup();
  drafts.length = 0;
  lookups.length = 0;
  selfHosted = false;
});

describe("CallSiteOverrideRow provider picker", () => {
  test("a pin this assistant cannot select is shown as itself, marked unavailable", () => {
    // `ollama` is local-only, so a platform-hosted assistant cannot pick it.
    renderRow({ provider: "ollama", model: "llama3" });

    const labels = triggerLabels();
    expect(labels.some((l) => l.includes("Ollama"))).toBe(true);
    // The bug this guards: showing a provider the draft does not hold.
    expect(labels.some((l) => l.includes("Anthropic"))).toBe(false);
  });

  test("a provider this assistant cannot reach is offered disabled with the reason", () => {
    renderRow({ provider: "ollama", model: "llama3" });

    fireEvent.click(providerTrigger());

    const ollama = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    ).filter((o) => o.textContent?.includes("Ollama"));
    // One row, stating the restriction rather than hiding the provider or
    // duplicating it as an unavailable pin.
    expect(ollama).toHaveLength(1);
    expect(ollama[0]?.textContent).toContain("Self-hosted only");
    expect(ollama[0]?.getAttribute("aria-disabled")).toBe("true");
    expect(optionLabels().some((l) => l.includes("(unavailable)"))).toBe(false);
  });

  test("picking a real provider over an unavailable pin saves that provider", () => {
    // The repair path. Under the old fallback display this was impossible:
    // the trigger already showed Anthropic, so choosing Anthropic was a
    // no-op and the stale `ollama` was saved.
    renderRow({ provider: "ollama", model: "llama3" });

    fireEvent.click(providerTrigger());
    const anthropic = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((o) => o.textContent?.trim() === "Anthropic");
    expect(anthropic).toBeTruthy();
    fireEvent.click(anthropic!);

    expect(drafts.length).toBeGreaterThan(0);
    expect(drafts.at(-1)).toMatchObject({ provider: "anthropic" });
  });

  test("a selectable pin is not marked unavailable", () => {
    renderRow({ provider: "anthropic", model: "claude-opus-5" });

    fireEvent.click(providerTrigger());

    expect(optionLabels().some((l) => l.includes("(unavailable)"))).toBe(false);
  });

  test("on a self-hosted assistant ollama is a normal option", () => {
    selfHosted = true;
    renderRow({ provider: "ollama", model: "llama3" });

    fireEvent.click(providerTrigger());

    expect(optionLabels().some((l) => l.includes("(unavailable)"))).toBe(false);
    expect(optionLabels().some((l) => l.includes("Ollama"))).toBe(true);
  });
});

/** The row renders three pickers in order: profile, provider, model. */
function modelTrigger(): HTMLElement {
  const triggers = document.querySelectorAll<HTMLElement>(
    'button[role="combobox"]',
  );
  const el = triggers[2];
  if (!el) {
    throw new Error(
      `expected a model trigger, saw ${triggers.length} comboboxes`,
    );
  }
  return el;
}

const API_KEY_CONNECTION = {
  name: "openai-personal",
  provider: "openai",
  auth: { type: "api_key", credential: "credential/openai" },
};

const SUBSCRIPTION_CONNECTION = {
  name: "chatgpt-subscription",
  provider: "chatgpt",
  auth: { type: "oauth_subscription", credential: "credential/chatgpt" },
};

describe("CallSiteOverrideRow model picker under a ChatGPT subscription", () => {
  test("the subscription does not limit the openai picker", () => {
    // Dispatch matches connections by exact provider, so the subscription
    // never serves an openai override.
    renderRow({ provider: "openai", model: "gpt-5.6-luna" }, [
      SUBSCRIPTION_CONNECTION,
    ]);

    fireEvent.click(modelTrigger());

    expect(optionLabels().some((l) => l.includes("Nano"))).toBe(true);
  });

  test("the subscription row adds ChatGPT to the provider picker", () => {
    renderRow({ provider: "openai", model: "gpt-5.6-luna" }, [
      SUBSCRIPTION_CONNECTION,
    ]);

    fireEvent.click(providerTrigger());

    expect(optionLabels().some((l) => l.includes("ChatGPT Subscription"))).toBe(
      true,
    );
  });

  test("without the subscription row ChatGPT is not offered", () => {
    renderRow({ provider: "openai", model: "gpt-5.6-luna" }, [
      API_KEY_CONNECTION,
    ]);

    fireEvent.click(providerTrigger());

    expect(optionLabels().some((l) => l.includes("ChatGPT Subscription"))).toBe(
      false,
    );
  });

  test("a chatgpt draft offers the subscription's own models and keeps a saved one", () => {
    renderRow({ provider: "chatgpt", model: "gpt-saved" }, [
      SUBSCRIPTION_CONNECTION,
    ]);

    expect(triggerLabels().slice(1)).toEqual([
      "ChatGPT Subscription",
      "gpt-saved",
    ]);
    fireEvent.click(modelTrigger());
    expect(optionLabels()).toEqual(["GPT Future", "gpt-saved"]);
    expect(lookups).not.toContain("claude");
  });

  test("a claude subscription draft offers the models Claude Code lists", () => {
    renderRow({ provider: "claude-agent-sdk", model: "claude-future" });

    fireEvent.click(modelTrigger());
    expect(optionLabels()).toEqual(["Claude Future"]);
    expect(lookups).not.toContain("chatgpt");
  });

  test("picking ChatGPT asks for a model instead of assuming one", () => {
    renderRow({ provider: "openai", model: "gpt-5.6-luna" }, [
      SUBSCRIPTION_CONNECTION,
    ]);

    fireEvent.click(providerTrigger());
    const chatgpt = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((o) => o.textContent?.includes("ChatGPT Subscription"));
    fireEvent.click(chatgpt!);

    expect(drafts.at(-1)).toMatchObject({ provider: "chatgpt", model: "" });
  });

  test("other providers never look up a subscription's models", () => {
    renderRow({ provider: "openai", model: "gpt-5.6-luna" });
    expect(lookups).toEqual([]);
  });

  test("a chatgpt draft without the subscription renders as an unavailable pin", () => {
    renderRow({ provider: "chatgpt", model: "gpt-5.6-terra" }, [
      API_KEY_CONNECTION,
    ]);

    fireEvent.click(providerTrigger());

    expect(
      optionLabels().some((l) =>
        l.includes("ChatGPT Subscription (unavailable)"),
      ),
    ).toBe(true);
  });

  test("without connection data openai offers its catalog", () => {
    renderRow({ provider: "openai", model: "gpt-5.6-luna" });

    fireEvent.click(modelTrigger());

    expect(optionLabels().some((l) => l.includes("Nano"))).toBe(true);
  });

  test("a stored pin the catalog lacks stays visible as unavailable", () => {
    renderRow({ provider: "openai", model: "gpt-gone" });

    expect(triggerLabels()).toContain("gpt-gone (unavailable)");
    fireEvent.click(modelTrigger());
    expect(optionLabels()).toContain("gpt-gone (unavailable)");
  });
});
