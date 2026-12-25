import { describe, expect, test } from "bun:test";

import { takePiece } from "../page-view.js";

const LINES = Array.from({ length: 20 }, (_, i) => `line ${i} text`);
const TEXT = LINES.join("\n");

describe("takePiece", () => {
  test("returns short content whole, with no note", () => {
    expect(takePiece(TEXT, {}, 10_000)).toEqual({ text: TEXT, complete: true });
  });

  test("pieces end at line breaks and add up to the whole", () => {
    let offset = 0;
    let joined = "";
    for (;;) {
      const piece = takePiece(TEXT, { offset }, 50);
      joined += piece.text;
      expect(piece.complete).toBe(false);
      if (!piece.note) {
        break;
      }
      expect(TEXT[offset + piece.text.length]).toBe("\n");
      offset += piece.text.length;
      expect(piece.note).toContain(`Continue with offset ${offset}`);
    }
    expect(joined).toBe(TEXT);
  });

  test("a query keeps matching lines and the lines around them", () => {
    const piece = takePiece(TEXT, { query: "LINE 7" }, 10_000, 1);
    expect(piece.text.split("\n")).toEqual([
      "line 6 text",
      "line 7 text",
      "line 8 text",
    ]);
  });

  test("a query that matches nothing says so", () => {
    const piece = takePiece(TEXT, { query: "refund" }, 10_000);
    expect(piece.text).toBe("");
    expect(piece.note).toContain('matches "refund"');
  });

  test("an offset past the end returns nothing instead of failing", () => {
    expect(takePiece(TEXT, { offset: 99_999 }, 50).text).toBe("");
  });
});
