/**
 * The Backups tab of the debug page for a self-hosted assistant: the on/off
 * switch with the last and next backup, above the list, which mixes scheduled
 * backups with the ones the CLI makes. Both parts fetch their own data, so
 * `beforeEach` answers the daemon's reads from fixtures.
 */
import type { Meta, StoryObj } from "@storybook/react-vite";

import { useAssistantLifecycleStore } from "@/assistant/lifecycle-store";
import { BackupsPanel } from "@/domains/settings/components/panels/backups-panel";
import { client as daemonClient } from "@/generated/daemon/client.gen";
import type { BackupStatusGetResponse } from "@/generated/daemon/types.gen";
import { setSelfHostedConnection } from "@/lib/self-hosted/connection";
import { fixtureNotFound, stubClientFetch } from "@/lib/stub-client-fetch";
import { useResolvedAssistantsStore } from "@/stores/resolved-assistants-store";

const LOCAL_DIR = "/home/story/.vellum/backups/local";
const CLI_DIR = "/home/story/.local/share/vellum/backups";

const BACKUPS = {
  local: {
    snapshots: ["20260916-030000", "20260915-030000", "20260914-030000"].map(
      (stamp, index) => ({
        path: `${LOCAL_DIR}/backup-${stamp}.vbundle`,
        filename: `backup-${stamp}.vbundle`,
        created_at: `2026-09-${16 - index}T03:00:00.000Z`,
        size_bytes: 1_720_000_000 - index * 15_000_000,
        encrypted: false,
      }),
    ),
  },
  offsite: [],
  cli: {
    snapshots: [
      {
        path: `${CLI_DIR}/story-pre-upgrade-2026-09-15T18-20-07-512Z.vbundle`,
        filename: "story-pre-upgrade-2026-09-15T18-20-07-512Z.vbundle",
        created_at: "2026-09-15T18:20:07.512Z",
        size_bytes: 1_690_000_000,
        encrypted: false,
        kind: "pre-upgrade",
      },
    ],
  },
};

const STATUS: BackupStatusGetResponse = {
  enabled: true,
  intervalHours: 24,
  retention: 3,
  lastRunAt: "2026-09-16T03:00:00.000Z",
  nextRunAt: "2099-09-17T03:00:00.000Z",
  localDir: LOCAL_DIR,
  localSnapshotCount: 3,
  offsiteEnabled: false,
  offsite: [],
};

function stubDaemon(status: BackupStatusGetResponse, backups: object) {
  return stubClientFetch(daemonClient, (request) => {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/backup/status")) {
      return Response.json(status);
    }
    return pathname.endsWith("/backups")
      ? Response.json(backups)
      : fixtureNotFound();
  });
}

const meta = {
  title: "Settings/BackupsPanel",
  component: BackupsPanel,
  parameters: { layout: "padded" },
  beforeEach: () => {
    // With its own address set, the list never asks the platform.
    setSelfHostedConnection({ url: "https://storybook.invalid", token: null });
    const restoreDaemon = stubDaemon(STATUS, BACKUPS);
    const { assistantState } = useAssistantLifecycleStore.getState();
    const { activeAssistantId } = useResolvedAssistantsStore.getState();
    useAssistantLifecycleStore.setState({
      assistantState: { kind: "self_hosted" },
    });
    useResolvedAssistantsStore.setState({ activeAssistantId: "story" });
    return () => {
      setSelfHostedConnection(null);
      restoreDaemon();
      useAssistantLifecycleStore.setState({ assistantState });
      useResolvedAssistantsStore.setState({ activeAssistantId });
    };
  },
} satisfies Meta<typeof BackupsPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Daily backups on, with three of them and one made before an upgrade. */
export const On: Story = {};

/** Backups off and none made yet. */
export const OffAndEmpty: Story = {
  beforeEach: () =>
    stubDaemon(
      { ...STATUS, enabled: false, lastRunAt: null, nextRunAt: null },
      { local: { snapshots: [] }, offsite: [], cli: { snapshots: [] } },
    ),
};
