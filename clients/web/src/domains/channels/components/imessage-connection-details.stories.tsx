import type { Meta, StoryObj } from "@storybook/react-vite";

import { IMessageConnectionDetails } from "@/domains/channels/components/imessage-connection-details";
import { integrationsImessageConfigGetQueryKey } from "@/generated/daemon/@tanstack/react-query.gen";
import { withQueryCache } from "@/lib/story-query-cache";

const ASSISTANT_ID = "asst_story";

const meta: Meta<typeof IMessageConnectionDetails> = {
  title: "Channels/IMessageConnectionDetails",
  component: IMessageConnectionDetails,
  args: { assistantId: ASSISTANT_ID },
  decorators: [
    withQueryCache((client) => {
      client.setQueryData(
        integrationsImessageConfigGetQueryKey({
          path: { assistant_id: ASSISTANT_ID },
        }),
        {
          hasToken: true,
          connected: true,
          line: "+12025550100",
          guardianHandle: "+12025550123",
        },
      );
    }),
  ],
};

export default meta;

export const Connected: StoryObj<typeof IMessageConnectionDetails> = {};
