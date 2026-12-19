import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { client } from "@/generated/daemon/client.gen";
import { withQueryCache } from "@/lib/story-query-cache";
import { fixtureNotFound, stubClientFetch } from "@/lib/stub-client-fetch";

import { IMessageSetupWizard } from "./imessage-setup-wizard";

const LINE = "+12025550100";

const meta: Meta<typeof IMessageSetupWizard> = {
  title: "Contacts/IMessageSetupWizard",
  component: IMessageSetupWizard,
  args: { assistantId: "asst_story" },
};

export default meta;

type Story = StoryObj<typeof IMessageSetupWizard>;

/** What the assistant and Linq answer while a story runs. */
interface Answers {
  hasToken?: boolean;
  saveStatus?: string;
  lines?: string[];
  connectStatus?: string;
}

function answering({
  hasToken = true,
  saveStatus = "saved",
  lines = [LINE],
  connectStatus = "waiting_for_text",
}: Answers): Pick<Story, "beforeEach" | "decorators"> {
  return {
    beforeEach: () =>
      stubClientFetch(client, ({ url, method }) => {
        if (url.endsWith("/imessage/config")) {
          return Response.json(
            method === "POST"
              ? { status: saveStatus }
              : { hasToken, connected: false },
          );
        }
        if (url.endsWith("/imessage/lines")) {
          return Response.json({ status: "ok", lines });
        }
        if (url.endsWith("/imessage/connect")) {
          return Response.json({ status: connectStatus });
        }
        return fixtureNotFound();
      }),
    // 400px matches the chat drawer this also renders in.
    decorators: [
      (Story) => (
        <div style={{ width: 400, margin: "2rem auto" }}>
          <Story />
        </div>
      ),
      withQueryCache(),
    ],
  };
}

/** Walk to the last step the way an owner does. */
const enterAddress: Story["play"] = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await userEvent.type(
    await canvas.findByLabelText(/Your iMessage number/),
    "+12025550123",
  );
  await userEvent.click(canvas.getByRole("button", { name: "Continue" }));
};

export const Token: Story = answering({ hasToken: false });

export const TokenRefused: Story = {
  ...answering({ hasToken: false, saveStatus: "token_refused" }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(
      await canvas.findByLabelText("Linq API token"),
      "not-a-token",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Continue" }));
  },
};

/** A stored token is not asked for again. */
export const Address: Story = answering({});

export const SeveralLines: Story = answering({
  lines: [LINE, "+12025550101"],
});

export const WaitingForText: Story = {
  ...answering({}),
  play: enterAddress,
};

export const ArrivedAsSms: Story = {
  ...answering({ connectStatus: "not_imessage" }),
  play: enterAddress,
};

export const Connected: Story = {
  ...answering({ connectStatus: "connected" }),
  play: enterAddress,
};
