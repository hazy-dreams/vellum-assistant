import type { ContentBlock } from "../../providers/types.js";

type ThinkingBlock = Extract<ContentBlock, { type: "thinking" }>;

/** The signature's block-kind field, with its length: `narration`. */
const PROGRESS_UPDATE_KIND = "\x42\x09narration";

/**
 * Claude's short notes between tool calls are written for the person watching,
 * but arrive as `thinking` blocks. The signature names the kind of block, and
 * only that tells a note from reasoning, which can carry text too. Returns the
 * note as the text it is, or the block unchanged when it is reasoning, empty,
 * or signed in a form this does not recognize.
 * https://platform.claude.com/docs/en/build-with-claude/thinking/progress-updates
 */
export function progressUpdateAsText(block: ThinkingBlock): ContentBlock {
  const head = Buffer.from(block.signature.slice(0, 64), "base64");
  return block.thinking.trim() && head.includes(PROGRESS_UPDATE_KIND)
    ? { type: "text", text: block.thinking }
    : block;
}
