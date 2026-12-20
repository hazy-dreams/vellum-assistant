import { describe, expect, it } from "bun:test";

import { formatForIMessage } from "./format.js";

/** The text a format call sends, with each style's words. */
function styled(source: string) {
  const { part } = formatForIMessage(source);
  if (part.type !== "text") {
    throw new Error("expected a text");
  }
  return [
    part.value,
    ...(part.text_decorations ?? []).map(({ range, style }) => [
      style,
      part.value.slice(...range),
    ]),
  ];
}

describe("formatForIMessage", () => {
  it("turns markdown styles into ranges over plain text", () => {
    expect(styled("that's **huge** and _very_ ~~fine~~ odd")).toEqual([
      "that's huge and very fine odd",
      ["bold", "huge"],
      ["italic", "very"],
      ["strikethrough", "fine"],
    ]);
  });

  it("counts an emoji the way Linq does", () => {
    expect(formatForIMessage("\u{1F680} **go**").part).toEqual({
      type: "text",
      value: "\u{1F680} go",
      text_decorations: [{ range: [3, 5], style: "bold" }],
    });
  });

  it("overlaps nested styles", () => {
    expect(styled("**all _of_ it**")).toEqual([
      "all of it",
      ["italic", "of"],
      ["bold", "all of it"],
    ]);
  });

  it("styles inside lists and leaves the list as written", () => {
    expect(styled("- **Milk**: done\n- Eggs\n\n1. `a*b*c`")).toEqual([
      "- Milk: done\n- Eggs\n\n1. `a*b*c`",
      ["bold", "Milk"],
    ]);
  });

  it("reads a heading as bold", () => {
    expect(styled("## Tonight\nfive things")).toEqual([
      "Tonight\nfive things",
      ["bold", "Tonight"],
    ]);
  });

  it("leaves code, arithmetic, ranges and plain text alone", () => {
    for (const text of [
      "```ts\nconst a = **b**;\n```",
      "2*3*4 is 24",
      "snake_case_name",
      "~5~ or ~10 minutes",
      "a & b < c\\d",
      "   leading space",
    ]) {
      expect(styled(text)).toEqual([text]);
    }
  });

  it("writes a labeled link out and keeps a plain URL", () => {
    expect(styled("see [the **docs**](https://a.example/x) ok")).toEqual([
      "see the docs (https://a.example/x) ok",
      ["bold", "docs"],
    ]);
    expect(styled("see https://a.example/x ok")).toEqual([
      "see https://a.example/x ok",
    ]);
    expect(styled("[https://a.example](https://a.example) ok")).toEqual([
      "https://a.example ok",
    ]);
  });

  it("caps the styles at Linq's limit", () => {
    const { part } = formatForIMessage("**a** ".repeat(120));
    expect(part).toHaveProperty("text_decorations.length", 100);
  });

  it("sends a lone URL or markdown link as a card", () => {
    const url = "https://a.example/x?y=1";
    for (const text of [url, ` ${url}\n`, `[read this](${url})`]) {
      expect(formatForIMessage(text)).toEqual({
        part: { type: "link", value: url },
      });
    }
  });

  it("makes no card for what can't have one", () => {
    for (const text of [
      "http://localhost:3000/x",
      `https://a.example/${"x".repeat(2048)}`,
      "https://a.example and more",
      "mailto:someone@a.example",
    ]) {
      expect(formatForIMessage(text).part.type).toBe("text");
    }
  });

  it("plays an effect for a lone celebratory emoji only", () => {
    expect(formatForIMessage("\u{1F389}")).toEqual({
      part: { type: "text", value: "\u{1F389}" },
      effect: { type: "screen", name: "confetti" },
    });
    for (const heart of ["\u2764\uFE0F", "\u2764"]) {
      expect(formatForIMessage(heart).effect?.name).toBe("love");
    }
    expect(formatForIMessage("done \u{1F389}").effect).toBeUndefined();
    expect(formatForIMessage("\u{1F44D}").effect).toBeUndefined();
    expect(formatForIMessage("constructor").effect).toBeUndefined();
  });

  it("keeps a URL in an indented code block as text", () => {
    const url = "https://a.example/x";
    expect(formatForIMessage(`    ${url}`).part).toEqual({
      type: "text",
      value: `    ${url}`,
    });
    expect(formatForIMessage(`${url}\n`).part).toEqual({
      type: "link",
      value: url,
    });
  });
});
