/**
 * Turn one text of a reply into what Linq sends for it.
 *
 * Linq delivers markdown literally, so bold, italic, strikethrough and
 * headings become style ranges over plain text. A text that is only a URL goes
 * as a link, which iMessage shows as a preview card. A text that is only a
 * celebratory emoji also plays the matching screen effect. Everything else,
 * including code and list markers, is sent as written.
 */

import type { Nodes } from "mdast";

import { parseMarkdown } from "../../content/parse.js";

type Style = "bold" | "italic" | "strikethrough";

interface TextDecoration {
  /** `[start, end)` in UTF-16 code units. */
  range: [number, number];
  style: Style;
}

export type LinqContentPart =
  | { type: "text"; value: string; text_decorations?: TextDecoration[] }
  | { type: "link"; value: string };

export interface FormattedText {
  part: LinqContentPart;
  effect?: { type: "screen"; name: string };
}

const MAX_DECORATIONS = 100;
const MAX_LINK_CHARS = 2048;
const WORD = /[\p{L}\p{N}]/u;

const EMOJI_EFFECTS = new Map([
  ["🎉", "confetti"],
  ["🎊", "confetti"],
  ["🎆", "fireworks"],
  ["🎈", "balloons"],
  ["🎂", "happy_birthday"],
  ["✨", "sparkles"],
  ["❤", "love"],
]);

/** The URL, when it is one a preview card can be made for. */
export function previewableUrl(text: string): string | undefined {
  if (!/^https?:\/\/\S+$/i.test(text) || text.length > MAX_LINK_CHARS) {
    return undefined;
  }
  return URL.canParse(text) && new URL(text).hostname.includes(".")
    ? text
    : undefined;
}

export function formatForIMessage(text: string): FormattedText {
  const trimmed = text.trimEnd();
  const url = previewableUrl(trimmed) ?? loneMarkdownLink(trimmed);
  if (url) {
    return { part: { type: "link", value: url } };
  }
  const effect = EMOJI_EFFECTS.get(trimmed.replaceAll("\uFE0F", ""));
  const { value, decorations } = applyMarkdown(text);
  return {
    part: {
      type: "text",
      value,
      ...(decorations.length > 0
        ? { text_decorations: decorations.slice(0, MAX_DECORATIONS) }
        : {}),
    },
    ...(effect ? { effect: { type: "screen", name: effect } } : {}),
  };
}

/** The target of a text that is one markdown link and nothing else. */
function loneMarkdownLink(text: string): string | undefined {
  const [block, ...rest] = parseMarkdown(text).children;
  if (rest.length > 0 || block?.type !== "paragraph") {
    return undefined;
  }
  const [node] = block.children;
  return block.children.length === 1 && node?.type === "link"
    ? previewableUrl(node.url)
    : undefined;
}

/**
 * Drop the markers of the styles iMessage can draw, keeping the rest of the
 * source exactly as written.
 */
function applyMarkdown(source: string): {
  value: string;
  decorations: TextDecoration[];
} {
  let value = "";
  let cursor = 0;
  const decorations: TextDecoration[] = [];

  const copyTo = (offset: number) => {
    value += source.slice(cursor, offset);
    cursor = offset;
  };

  const visit = (node: Nodes) => {
    if (!("children" in node)) {
      return;
    }
    const span = offsetsOf(node);
    const inner = innerOffsets(node);
    const style = span && inner ? styleOf(node, source, span) : undefined;
    if (span && inner && (style || isLabeledLink(node, source, span))) {
      copyTo(span[0]);
      cursor = inner[0];
      const start = value.length;
      node.children.forEach(visit);
      copyTo(inner[1]);
      if (style && value.length > start) {
        decorations.push({ range: [start, value.length], style });
      }
      if (
        node.type === "link" &&
        source.slice(inner[0], inner[1]) !== node.url
      ) {
        value += ` (${node.url})`;
      }
      cursor = span[1];
      return;
    }
    node.children.forEach(visit);
  };

  visit(parseMarkdown(source));
  copyTo(source.length);
  return { value, decorations };
}

type Offsets = readonly [number, number];

function offsetsOf(node: Nodes): Offsets | undefined {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined ? undefined : [start, end];
}

/** Where a node's content sits, without the markers around it. */
function innerOffsets(node: Nodes): Offsets | undefined {
  if (!("children" in node)) {
    return undefined;
  }
  const first = node.children[0];
  const last = node.children.at(-1);
  const start = first && offsetsOf(first);
  const end = last && offsetsOf(last);
  return start && end ? [start[0], end[1]] : undefined;
}

function styleOf(
  node: Nodes,
  source: string,
  [start, end]: Offsets,
): Style | undefined {
  if (node.type === "heading") {
    return "bold";
  }
  // Markers inside a word are usually arithmetic or a path, not emphasis.
  if (WORD.test(source.charAt(start - 1)) || WORD.test(source.charAt(end))) {
    return undefined;
  }
  switch (node.type) {
    case "strong":
      return "bold";
    case "emphasis":
      return "italic";
    case "delete":
      return source.startsWith("~~", start) ? "strikethrough" : undefined;
    default:
      return undefined;
  }
}

/** A `[label](url)` link, as opposed to a URL written out in the text. */
function isLabeledLink(node: Nodes, source: string, [start]: Offsets): boolean {
  return node.type === "link" && source[start] === "[";
}
