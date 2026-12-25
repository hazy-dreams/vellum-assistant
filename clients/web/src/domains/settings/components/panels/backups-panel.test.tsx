import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";

import type { BackupStatusGetResponse } from "@/generated/daemon/types.gen";

let platformGate: "full" | "gated" | "disabled" = "gated";
let status: BackupStatusGetResponse;
let failSave = false;
let toastErrors: string[] = [];

mock.module("@/assistant/use-active-assistant-id", () => ({
  useActiveAssistantId: () => "alpha",
}));
mock.module("@/hooks/use-platform-gate", () => ({
  usePlatformGate: () => platformGate,
}));
mock.module("@/domains/settings/components/assistant-backups", () => ({
  AssistantBackups: () => <div>backup list</div>,
}));
mock.module("@/components/platform-login-notice", () => ({
  PlatformLoginNotice: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
mock.module("@vellumai/design-library/components/toast", () => ({
  toast: { error: (message: string) => toastErrors.push(message) },
}));

const actualSdk = await import("@/generated/daemon/sdk.gen");
async function configPatch({ body }: { body: { backup: object } }) {
  if (failSave) {
    throw new Error("no");
  }
  status = { ...status, ...body.backup };
  return { data: {} };
}
mock.module("@/generated/daemon/sdk.gen", () => ({
  ...actualSdk,
  backupStatusGet: async () => ({ data: status }),
  configPatch,
}));

const { BackupsPanel } = await import("./backups-panel");

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BackupsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  platformGate = "gated";
  failSave = false;
  toastErrors = [];
  status = {
    enabled: false,
    intervalHours: 24,
    retention: 3,
    lastRunAt: null,
    nextRunAt: null,
    localDir: "/backups",
    localSnapshotCount: 0,
    offsiteEnabled: false,
    offsite: [],
  };
});
afterEach(() => cleanup());

describe("BackupsPanel", () => {
  test("a self-hosted assistant shows its schedule and its list", async () => {
    renderPanel();

    expect(await screen.findByText("Backs up every 24 hours.")).toBeDefined();
    expect(screen.getByText("Never")).toBeDefined();
    expect(screen.getByText("Off")).toBeDefined();
    expect(screen.getByText("backup list")).toBeDefined();
  });

  test("turning backups on shows a due run as coming up soon", async () => {
    status.lastRunAt = "2026-10-21T13:48:00.000Z";
    renderPanel();

    fireEvent.click(await screen.findByRole("switch"));

    expect(await screen.findByText("In the next few minutes")).toBeDefined();
    expect(status.enabled).toBe(true);
  });

  test("choosing how many to keep saves that and leaves backups off", async () => {
    // Set from the command line, so not one of the usual choices.
    status.retention = 4;
    renderPanel();

    const keep = await screen.findByRole("combobox", {
      name: "Backups to keep",
    });
    expect(keep.textContent).toBe("4");
    fireEvent.keyDown(keep, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "7" }));

    await waitFor(() => expect(keep.textContent).toBe("7"));
    expect(status.retention).toBe(7);
    expect(status.enabled).toBe(false);
  });

  test("a failed change says so and leaves the switch where it was", async () => {
    failSave = true;
    renderPanel();

    const toggle = await screen.findByRole("switch");
    fireEvent.click(toggle);

    await waitFor(() => expect(toastErrors.length).toBe(1));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  test("a platform-hosted assistant has no schedule of its own", () => {
    platformGate = "full";
    renderPanel();
    expect(screen.getByText("backup list")).toBeDefined();
    expect(screen.queryByRole("switch")).toBeNull();

    cleanup();
    platformGate = "disabled";
    renderPanel();
    expect(screen.queryByText("backup list")).toBeNull();
    expect(screen.getByText(/log in/i)).toBeDefined();
  });
});
