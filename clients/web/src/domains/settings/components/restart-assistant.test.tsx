import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import type { RemoteRestartOutcome } from "@/domains/settings/restart-remote-assistant";

const localMode = await import("@/lib/local-mode");
const host = await import("@/runtime/local-mode-host");
const toastModule = await import("@vellumai/design-library/components/toast");

let hostAvailable = false;
let remoteOutcome: RemoteRestartOutcome = "back";
let log: string[] = [];

mock.module("@/lib/local-mode", () => ({
  ...localMode,
  isCliWakeableAssistant: () => true,
}));
mock.module("@/runtime/local-mode-host", () => ({
  ...host,
  isLocalModeHostAvailable: () => hostAvailable,
  sleepLocalAssistantHost: async () => {
    log.push("sleep");
    return { ok: true };
  },
  wakeLocalAssistantHost: async () => {
    log.push("wake");
    return { ok: true };
  },
}));
mock.module("@/domains/settings/restart-remote-assistant", () => ({
  restartRemoteAssistant: async () => {
    log.push("route");
    return remoteOutcome;
  },
}));
mock.module("@vellumai/design-library/components/toast", () => ({
  ...toastModule,
  toast: {
    ...toastModule.toast,
    info: () => log.push("info"),
    success: () => log.push("success"),
    error: () => log.push("error"),
  },
}));

const { RestartAssistant } =
  await import("@/domains/settings/components/restart-assistant");

async function pressRestart() {
  render(<RestartAssistant assistantId="a-1" isLocal />);
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  const buttons = await screen.findAllByRole("button", { name: "Restart" });
  fireEvent.click(buttons[buttons.length - 1]!);
  await new Promise((resolve) => setTimeout(resolve, 50));
}

beforeEach(() => {
  log = [];
  remoteOutcome = "back";
});
afterEach(cleanup);

describe("RestartAssistant", () => {
  test("on the assistant's machine, uses the CLI and never the gateway", async () => {
    hostAvailable = true;
    await pressRestart();
    expect(log).toEqual(["info", "sleep", "wake", "success"]);
  });

  test("anywhere else, asks the assistant", async () => {
    hostAvailable = false;
    await pressRestart();
    expect(log).toEqual(["route", "success"]);
  });

  test("shows an error when it does not come back", async () => {
    hostAvailable = false;
    remoteOutcome = "not-back";
    await pressRestart();
    expect(log).toEqual(["route", "error"]);
  });
});
