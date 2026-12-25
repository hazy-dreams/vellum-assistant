/**
 * The low-storage banner and its three escalating modes.
 *
 * The settings mount (`general-page.tsx`) omits `onDismissWarning`, so it has
 * no dismiss X and no "Don't show again" checkbox; the chat mount
 * (`disk-pressure-banner-slot.tsx`) passes it. Both variants are storied below.
 */
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import type { DiskPressureStatus } from "@vellumai/assistant-api";

import { DiskPressureBanner } from "@/components/disk-pressure-banner";

function makeStatus(
  overrides: Partial<DiskPressureStatus> = {},
): DiskPressureStatus {
  return {
    enabled: true,
    state: "warning",
    locked: false,
    acknowledged: false,
    overrideActive: false,
    effectivelyLocked: false,
    lockId: null,
    usagePercent: 86,
    thresholdPercent: 85,
    path: "/workspace",
    lastCheckedAt: "2026-08-04T12:00:00Z",
    blockedCapabilities: [],
    error: null,
    ...overrides,
  };
}

const meta: Meta<typeof DiskPressureBanner> = {
  title: "Components/DiskPressureBanner",
  component: DiskPressureBanner,
  parameters: { layout: "padded" },
  argTypes: {
    mode: {
      control: "select",
      options: ["warning", "cleanup", "acknowledgement-required"],
    },
  },
  args: {
    status: makeStatus(),
    mode: "warning",
    onAcknowledge: () => {},
    onDismissWarning: () => {},
    onReviewWorkspaceData: () => {},
  },
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-[720px]">
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof DiskPressureBanner>;

/**
 * The chat mount: **Manage Storage** to free space, plus the dismiss
 * affordances.
 */
export const Warning: Story = {};

/**
 * The settings mount (`general-page.tsx`) passes no `onDismissWarning`, so the
 * banner is not dismissible and the "Don't show again" checkbox is gone.
 */
export const WarningNotDismissible: Story = {
  name: "Warning · settings mount (not dismissible)",
  args: { onDismissWarning: undefined },
};

/** Usage is unknown when the assistant reports a null percentage. */
export const WarningUnknownUsage: Story = {
  name: "Warning · unknown usage",
  args: { status: makeStatus({ usagePercent: null }) },
};

/**
 * Cleanup mode: the assistant is actively freeing space. Same CTA, but no
 * dismiss and no checkbox: the user cannot opt out of this one.
 */
export const Cleanup: Story = {
  args: {
    mode: "cleanup",
    status: makeStatus({ state: "warning", usagePercent: 94 }),
  },
};

/**
 * Critical: the banner turns `tone="error"` and collapses to a single
 * **Review** button, which opens the acknowledgement modal.
 */
export const CriticalAcknowledgementRequired: Story = {
  name: "Critical · Review (opens modal)",
  args: {
    mode: "acknowledgement-required",
    status: makeStatus({ state: "critical", usagePercent: 99 }),
  },
};

/**
 * Critical with a failed acknowledgement. The error renders inline above the
 * Review button as an alert.
 */
export const CriticalWithAcknowledgeError: Story = {
  name: "Critical · acknowledge failed",
  args: {
    mode: "acknowledgement-required",
    status: makeStatus({ state: "critical", usagePercent: 99 }),
    acknowledgeError: "Could not acknowledge. Please try again.",
  },
};

/**
 * The acknowledgement modal behind **Review**. The interaction below opens it on
 * the canvas; on this docs page play functions do not run, so open the canvas
 * (or click **Review**) to see it.
 */
export const CriticalModal: Story = {
  name: "Critical · acknowledgement modal",
  args: {
    mode: "acknowledgement-required",
    status: makeStatus({ state: "critical", usagePercent: 99 }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Review" }));
  },
};
