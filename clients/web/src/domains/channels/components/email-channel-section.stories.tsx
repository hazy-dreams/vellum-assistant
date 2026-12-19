import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { EmailChannelSection } from "@/domains/channels/components/email-channel-section";
import {
  integrationsAgentmailConfigGetQueryKey,
  integrationsAgentmailInboxesGetQueryKey,
} from "@/generated/daemon/@tanstack/react-query.gen";
import type { IntegrationsAgentmailConfigGetResponse } from "@/generated/daemon/types.gen";
import { withQueryCache } from "@/lib/story-query-cache";
import { conversationListOptions } from "@/utils/conversation-list-options";

const ASSISTANT_ID = "asst_story";
const ADDRESS = "assistant@example.com";

const meta: Meta<typeof EmailChannelSection> = {
  title: "Channels/EmailChannelSection",
  component: EmailChannelSection,
  args: {
    assistantId: ASSISTANT_ID,
    health: "ok",
    disconnectPending: false,
    onDisconnect: () => {},
  },
};

export default meta;

type Story = StoryObj<typeof EmailChannelSection>;

/** The section as an assistant with this AgentMail config shows it. */
function withConfig(
  config: IntegrationsAgentmailConfigGetResponse,
): Pick<Story, "decorators"> {
  const path = { assistant_id: ASSISTANT_ID };
  return {
    decorators: [
      withQueryCache((client) => {
        client.setQueryData(
          integrationsAgentmailConfigGetQueryKey({ path }),
          config,
        );
        client.setQueryData(integrationsAgentmailInboxesGetQueryKey({ path }), {
          status: "ok",
          inboxes: [
            { inboxId: "inbox-1", address: ADDRESS },
            { inboxId: "inbox-2", address: "other@example.com" },
          ],
        });
        client.setQueryData(conversationListOptions(ASSISTANT_ID).queryKey, {
          conversations: [
            { conversationId: "app-1", title: "Trip plans" },
            {
              conversationId: "text-1",
              title: "Texts",
              originChannel: "imessage",
            },
          ],
          hasMore: false,
        });
      }),
    ],
  };
}

const pickAgentMail: Story["play"] = async ({ canvasElement }) => {
  await userEvent.click(
    await within(canvasElement).findByRole("combobox", { name: "Provider" }),
  );
  await userEvent.click(
    await within(canvasElement.ownerDocument.body).findByRole("option", {
      name: "AgentMail",
    }),
  );
};

export const WebhookProvider: Story = withConfig({
  hasKey: false,
  connected: false,
});

export const AgentMailKey: Story = {
  ...withConfig({ hasKey: false, connected: false }),
  play: pickAgentMail,
};

/** A stored key is not asked for again. */
export const AgentMailInbox: Story = {
  ...withConfig({ hasKey: true, connected: false }),
  play: pickAgentMail,
};

export const Connected: Story = withConfig({
  hasKey: true,
  connected: true,
  address: ADDRESS,
});

export const WakesOneConversation: Story = withConfig({
  hasKey: true,
  connected: true,
  address: ADDRESS,
  conversationId: "text-1",
});

export const ChosenConversationGone: Story = withConfig({
  hasKey: true,
  connected: true,
  address: ADDRESS,
  conversationId: "deleted",
});
