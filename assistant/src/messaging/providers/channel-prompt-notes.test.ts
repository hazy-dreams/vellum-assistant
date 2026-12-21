import { describe, expect, test } from "bun:test";

import { CHANNEL_IDS } from "@vellumai/service-contracts/channels";

import {
  buildChannelCapabilityBlock,
  resolveChannelCapabilities,
} from "../../daemon/conversation-runtime-assembly.js";
import { channelPromptNotes, supportsChannelReaction } from "./index.js";

/** The list goes into the prompt, so it stays short. */
const MAX_FEATURE_CHARS = 600;

function blockFor(channel: string): string {
  return (
    buildChannelCapabilityBlock(resolveChannelCapabilities(channel, channel)) ??
    ""
  );
}

function listedFeatures(block: string): string[] {
  const lines = block.split("\n");
  const start = lines.indexOf("WHAT YOU CAN DO HERE:");
  if (start === -1) {
    return [];
  }
  return lines.slice(start + 1).filter((line) => line.startsWith("- "));
}

describe("channel features in <channel_capabilities>", () => {
  test("every channel that can react says so, and no other does", () => {
    for (const channel of CHANNEL_IDS) {
      expect({
        channel,
        listed: listedFeatures(blockFor(channel)).some((line) =>
          line.includes("react_to_message"),
        ),
      }).toEqual({ channel, listed: supportsChannelReaction(channel) });
    }
  });

  test("a channel's block lists its own features and nothing else", () => {
    for (const channel of CHANNEL_IDS) {
      expect(listedFeatures(blockFor(channel))).toEqual([
        ...(channelPromptNotes(channel).features ?? []),
      ]);
    }
    expect(blockFor("imessage")).toContain("preview card");
    expect(blockFor("telegram")).not.toContain("preview card");
  });

  test("a channel with nothing to offer gets no heading", () => {
    expect(blockFor("whatsapp")).not.toContain("WHAT YOU CAN DO HERE");
    expect(blockFor("vellum")).not.toContain("WHAT YOU CAN DO HERE");
  });

  test("each list stays short", () => {
    for (const channel of CHANNEL_IDS) {
      const features = channelPromptNotes(channel).features ?? [];
      expect({
        channel,
        short: features.join("\n").length <= MAX_FEATURE_CHARS,
      }).toEqual({ channel, short: true });
    }
  });
});
