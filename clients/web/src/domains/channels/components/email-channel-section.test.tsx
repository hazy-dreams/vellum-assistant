/**
 * Tests for `EmailChannelSection`: AgentMail is offered only by an assistant
 * that serves its routes, setup moves on only once AgentMail takes the key,
 * and a connected inbox can be pointed at one conversation and back.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { MemoryRouter } from "react-router";

import type { IntegrationsAgentmailConfigGetResponse } from "@/generated/daemon/types.gen";
import type { Conversation } from "@/types/conversation-types";

const ADDRESS = "assistant@example.com";
const PER_THREAD = "A new conversation for each email thread";

let servesAgentMail = true;
let config: IntegrationsAgentmailConfigGetResponse;
let keyStatus = "saved";
let connectBodies: unknown[] = [];
let conversationBodies: unknown[] = [];
let conversations: Conversation[] = [];

const sdk = await import("@/generated/daemon/sdk.gen");
mock.module("@/generated/daemon/sdk.gen", () => ({
  ...sdk,
  credentialsInspectPost: async () => ({ data: { hasSecret: false } }),
  integrationsAgentmailConfigGet: async () => {
    if (!servesAgentMail) {
      throw new Error("Not found");
    }
    return { data: config };
  },
  integrationsAgentmailConfigPost: async () => ({
    data: { status: keyStatus },
  }),
  integrationsAgentmailInboxesGet: async () => ({
    data: {
      status: "ok",
      inboxes: [
        { inboxId: "inbox-1", address: ADDRESS },
        { inboxId: "inbox-2", address: "other@example.com" },
      ],
    },
  }),
  integrationsAgentmailConnectPost: async ({ body }: { body: unknown }) => {
    connectBodies.push(body);
    config = { hasKey: true, connected: true, address: ADDRESS };
    return { data: { status: "connected" } };
  },
  integrationsAgentmailConversationPost: async ({
    body,
  }: {
    body: { conversationId: string | null };
  }) => {
    conversationBodies.push(body);
    config = { ...config, conversationId: body.conversationId ?? undefined };
    return { data: config };
  },
}));

const conversationQueries = await import("@/hooks/conversation-queries");
mock.module("@/hooks/conversation-queries", () => ({
  ...conversationQueries,
  useConversationListQuery: () => ({ conversations, hasData: true }),
}));

const { EmailChannelSection } =
  await import("@/domains/channels/components/email-channel-section");

beforeEach(() => {
  localStorage.clear();
  servesAgentMail = true;
  config = { hasKey: false, connected: false };
  keyStatus = "saved";
  connectBodies = [];
  conversationBodies = [];
  conversations = [
    { conversationId: "app-1", title: "Trip plans", originChannel: "vellum" },
    { conversationId: "text-1", title: "Texts", originChannel: "imessage" },
  ];
});
afterEach(cleanup);

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <EmailChannelSection
          assistantId="assistant"
          disconnectPending={false}
          onDisconnect={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openSelect(name: string) {
  fireEvent.click(await screen.findByRole("combobox", { name }));
  return (await screen.findAllByRole("option")).map((row) => row.textContent);
}

async function choose(name: string, option: RegExp | string) {
  await openSelect(name);
  fireEvent.click(screen.getByRole("option", { name: option }));
}

async function enterKey() {
  fireEvent.change(await screen.findByLabelText("AgentMail API key"), {
    target: { value: "agentmail-test-key" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("EmailChannelSection", () => {
  test("leaves AgentMail out when the assistant does not serve it", async () => {
    servesAgentMail = false;
    renderSection();
    expect(await openSelect("Provider")).toEqual(["Mailgun", "Resend"]);
  });

  test("walks from picking AgentMail to a connected inbox", async () => {
    renderSection();
    await choose("Provider", "AgentMail");
    await enterKey();
    await choose("Inbox", "other@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await screen.findByRole("button", { name: "Disconnect" });
    expect(screen.getByText(ADDRESS)).toBeTruthy();
    expect(connectBodies).toEqual([{ inboxId: "inbox-2" }]);
  });

  test("stays on the key step when AgentMail refuses the key", async () => {
    keyStatus = "key_refused";
    renderSection();
    await choose("Provider", "AgentMail");
    await enterKey();
    await screen.findByText(/AgentMail didn't accept this API key/);
    expect(screen.getByLabelText("AgentMail API key")).toBeTruthy();
  });

  test("does not ask for a stored key again", async () => {
    config = { hasKey: true, connected: false };
    renderSection();
    await choose("Provider", "AgentMail");
    await screen.findByRole("button", { name: "Connect" });
    expect(screen.queryByLabelText("AgentMail API key")).toBeNull();
  });

  test("points email at a conversation and back, channels listed first", async () => {
    config = { hasKey: true, connected: true, address: ADDRESS };
    renderSection();

    const rows = await openSelect("Email wakes");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain(PER_THREAD);
    expect(rows[1]).toContain("Texts");
    expect(rows[2]).toContain("Trip plans");
    fireEvent.click(screen.getByRole("option", { name: /Texts/ }));
    await waitFor(() =>
      expect(conversationBodies).toEqual([{ conversationId: "text-1" }]),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Email wakes" }).textContent,
      ).toContain("Texts"),
    );

    await choose("Email wakes", PER_THREAD);
    await waitFor(() =>
      expect(conversationBodies[1]).toEqual({ conversationId: null }),
    );
  });

  test("says so when the chosen conversation is gone", async () => {
    config = {
      hasKey: true,
      connected: true,
      address: ADDRESS,
      conversationId: "deleted",
    };
    renderSection();
    await screen.findByText("That conversation isn't in your list anymore");
  });
});
