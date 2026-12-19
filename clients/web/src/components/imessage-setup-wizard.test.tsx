/**
 * Tests for `IMessageSetupWizard`: a token is only moved past once Linq takes
 * it, a stored one is not asked for again, and the last step keeps asking
 * until the owner's first text connects.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const LINE = "+12025550100";
const OWNER = "+12025550123";

let hasToken = false;
let tokenStatus = "saved";
let lines = [LINE];
let connectStatuses: string[] = [];
let connectBodies: unknown[] = [];

const sdk = await import("@/generated/daemon/sdk.gen");
mock.module("@/generated/daemon/sdk.gen", () => ({
  ...sdk,
  integrationsImessageConfigGet: async () => ({
    data: { hasToken, connected: false },
  }),
  integrationsImessageConfigPost: async () => {
    hasToken = tokenStatus === "saved";
    return { data: { status: tokenStatus } };
  },
  integrationsImessageLinesGet: async () => ({ data: { status: "ok", lines } }),
  integrationsImessageConnectPost: async ({ body }: { body: unknown }) => {
    connectBodies.push(body);
    const status =
      connectStatuses.length > 1 ? connectStatuses.shift() : connectStatuses[0];
    return { data: { status } };
  },
}));

const { IMessageSetupWizard } =
  await import("@/components/imessage-setup-wizard");

beforeEach(() => {
  hasToken = false;
  tokenStatus = "saved";
  lines = [LINE];
  connectStatuses = ["connected"];
  connectBodies = [];
});
afterEach(cleanup);

function renderWizard(onConnected?: () => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <IMessageSetupWizard assistantId="assistant" onConnected={onConnected} />
    </QueryClientProvider>,
  );
}

async function enterToken() {
  fireEvent.change(await screen.findByLabelText("Linq API token"), {
    target: { value: "linq-test-token" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

async function enterAddress(value: string) {
  fireEvent.change(
    await screen.findByLabelText("Your iMessage number or email"),
    { target: { value } },
  );
}

describe("IMessageSetupWizard", () => {
  test("walks from token to connected", async () => {
    const onConnected = mock(() => {});
    renderWizard(onConnected);

    await enterToken();
    await screen.findByText(`Your assistant's line is ${LINE}.`);
    await enterAddress("+1 (202) 555-0123");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await screen.findByText("iMessage is connected");
    expect(connectBodies).toEqual([{ line: LINE, guardianHandle: OWNER }]);
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  test("stays on the token step when Linq refuses the token", async () => {
    tokenStatus = "token_refused";
    renderWizard();
    await enterToken();
    await screen.findByText(/Linq didn't accept this token/);
    expect(screen.getByLabelText("Linq API token")).toBeTruthy();
  });

  test("skips the token step when one is stored, and checks the address", async () => {
    hasToken = true;
    renderWizard();
    const isDisabled = () =>
      (screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement)
        .disabled;

    await enterAddress("2025550123");
    expect(isDisabled()).toBe(true);
    await enterAddress(LINE);
    expect(isDisabled()).toBe(true);
    await enterAddress(OWNER);
    expect(isDisabled()).toBe(false);
  });

  test("keeps checking until the text arrives", async () => {
    hasToken = true;
    connectStatuses = ["waiting_for_text", "not_imessage", "connected"];
    renderWizard();
    await enterAddress(OWNER);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await screen.findByText("Waiting for your text…");
    await screen.findByText(/arrived as SMS/, undefined, { timeout: 5000 });
    await screen.findByText("iMessage is connected", undefined, {
      timeout: 5000,
    });
    expect(connectBodies).toHaveLength(3);
  }, 15_000);
});
