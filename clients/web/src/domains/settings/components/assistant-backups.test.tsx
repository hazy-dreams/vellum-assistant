import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import type { AssistantBackup } from "@/assistant/api";

let platformHosted = true;
let platformGate: "full" | "disabled" = "full";
let exportFails = false;
const calls: string[] = [];
let toastErrors: string[] = [];
let toastSuccesses: string[] = [];
let backups: AssistantBackup[] = [];

mock.module("@/assistant/api", () => ({
  listAssistantBackups: async () => ({ ok: true, status: 200, data: backups }),
  createAssistantBackup: async () => ({ ok: true, status: 201, data: {} }),
  restoreAssistantBackup: async (_id: string, backup: AssistantBackup) => {
    calls.push(`restore:${backup.path}`);
    return { ok: true, status: 200, data: {} };
  },
}));

mock.module("@/hooks/use-platform-gate", () => ({
  useActiveAssistantIsPlatformHosted: () => platformHosted,
  usePlatformGate: () => platformGate,
}));

mock.module("@/domains/settings/teleport/managed-export", () => ({
  exportBundleFilename: (label: string) => `${label}-2026-10-02.vbundle`,
  exportManagedBundle: async (
    assistantId: string,
    { onStep }: { onStep?: (step: string) => void } = {},
  ) => {
    calls.push(`export:${assistantId}`);
    onStep?.("exporting");
    if (exportFails) {
      const { TeleportError } = await import(
        "@/domains/settings/teleport/teleport-types"
      );
      throw new TeleportError("export_failed", "Export failed (HTTP 500).");
    }
    return { bundleKey: "uploads/org-abc/bundle.vbundle", runtimeVersion: "1.2.3" };
  },
}));

mock.module("@/domains/settings/teleport/platform-migration-client", () => ({
  requestSignedDownloadUrl: async (
    bundleKey: string,
    targetRuntimeVersion: string | undefined,
    downloadFilename?: string,
  ) => {
    calls.push(
      `download-url:${bundleKey}:${targetRuntimeVersion}:${downloadFilename}`,
    );
    return "https://storage.example.com/download";
  },
}));

mock.module("@/runtime/native-file", () => ({
  saveFile: async (source: string, filename: string) => {
    calls.push(`save:${source}:${filename}`);
  },
}));

mock.module("@/lib/sentry/capture-error", () => ({
  captureError: () => {},
}));

mock.module("@vellumai/design-library/components/toast", () => ({
  toast: {
    success: (message: string) => {
      toastSuccesses.push(message);
    },
    error: (message: string) => {
      toastErrors.push(message);
    },
  },
}));

import { AssistantBackups } from "@/domains/settings/components/assistant-backups";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

async function confirmExport() {
  fireEvent.click(await screen.findByRole("button", { name: "Export" }));
  const dialog = await screen.findByRole("dialog");
  within(dialog).getByText(/credentials aren't included/i);
  fireEvent.click(within(dialog).getByRole("button", { name: "Export" }));
}

describe("AssistantBackups export", () => {
  beforeEach(() => {
    platformHosted = true;
    platformGate = "full";
    exportFails = false;
    calls.length = 0;
    toastErrors = [];
  });
  afterEach(() => cleanup());

  test("exports, then saves the bundle from a named signed download URL", async () => {
    render(<AssistantBackups assistantId="ast-1" />);

    await confirmExport();

    await waitFor(() =>
      expect(calls).toEqual([
        "export:ast-1",
        "download-url:uploads/org-abc/bundle.vbundle:1.2.3:ast-1-2026-10-02.vbundle",
        "save:https://storage.example.com/download:ast-1-2026-10-02.vbundle",
      ]),
    );
    expect(toastErrors).toEqual([]);
  });

  test("a failed export toasts and leaves the button ready", async () => {
    exportFails = true;
    render(<AssistantBackups assistantId="ast-1" />);

    await confirmExport();

    await waitFor(() =>
      expect(toastErrors).toEqual(["Failed to export the assistant."]),
    );
    expect(calls).toEqual(["export:ast-1"]);
    expect(
      (screen.getByRole("button", { name: "Export" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  test("cancelling the confirmation starts no export", async () => {
    render(<AssistantBackups assistantId="ast-1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Export" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toEqual([]);
  });

  test("a self-hosted assistant gets no Export button", async () => {
    platformHosted = false;
    render(<AssistantBackups assistantId="ast-1" />);

    await screen.findByRole("button", { name: "Create Backup" });
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });

  test("without a platform session there is no Export button", async () => {
    platformGate = "disabled";
    render(<AssistantBackups assistantId="ast-1" />);

    await screen.findByRole("button", { name: "Create Backup" });
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });

  test("switching assistants closes an open confirmation without exporting", async () => {
    const { rerender } = render(<AssistantBackups assistantId="ast-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Export" }));
    await screen.findByRole("dialog");

    rerender(<AssistantBackups assistantId="ast-2" />);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toEqual([]);
  });

  test("losing the platform session closes an open confirmation", async () => {
    const { rerender } = render(<AssistantBackups assistantId="ast-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Export" }));
    await screen.findByRole("dialog");

    platformGate = "disabled";
    rerender(<AssistantBackups assistantId="ast-1" />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    platformGate = "full";
    rerender(<AssistantBackups assistantId="ast-1" />);
    await screen.findByRole("button", { name: "Export" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("AssistantBackups list", () => {
  beforeEach(() => {
    platformHosted = false;
    platformGate = "full";
    calls.length = 0;
    toastErrors = [];
    toastSuccesses = [];
    backups = [
      {
        snapshot_name: "alpha-pre-upgrade-2026-12-24T04-05-07-972Z.vbundle",
        pvc: "",
        created_at: "2026-12-24T04:05:07.972Z",
        ready_to_use: true,
        backup_type: "pre-upgrade",
        size_bytes: 1_735_302_773,
        path: "/backups/alpha.vbundle",
      },
    ];
  });
  afterEach(() => {
    backups = [];
    cleanup();
  });

  test("shows what each backup was made for and its size", async () => {
    render(<AssistantBackups assistantId="ast-1" />);

    expect((await screen.findAllByText("Before upgrade")).length).toBe(2);
    expect(screen.getAllByText("1.6 GB").length).toBe(2);
  });

  test("restores only after confirming, then asks for a restart", async () => {
    render(<AssistantBackups assistantId="ast-1" />);

    const [restore] = await screen.findAllByRole("button", { name: "Restore" });
    fireEvent.click(restore!);
    expect(calls).toEqual([]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));

    await waitFor(() => expect(toastSuccesses.length).toBe(1));
    expect(calls).toEqual(["restore:/backups/alpha.vbundle"]);
    expect(toastSuccesses[0]).toMatch(/restart your assistant/i);
  });
});
