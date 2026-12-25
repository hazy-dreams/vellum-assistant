import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

import {
  forgetAllSavedPages,
  forgetSavedPage,
  savePage,
} from "../saved-pages.js";

describe("saved pages", () => {
  test("keeps one file per session until it is forgotten", () => {
    const first = savePage("one", "old page")!;
    const other = savePage("two", "other page")!;
    expect(savePage("one", "new page")).toBe(first);
    expect(readFileSync(first, "utf8")).toBe("new page");

    forgetSavedPage("one");
    expect(existsSync(first)).toBe(false);
    expect(existsSync(other)).toBe(true);

    forgetAllSavedPages();
    expect(existsSync(other)).toBe(false);
    expect(readFileSync(savePage("one", "again")!, "utf8")).toBe("again");
  });

  test("a session name can't point outside the folder", () => {
    const path = savePage("../../escape", "text")!;
    expect(path).toContain("browser-pages/..%2F..%2Fescape.txt");
  });
});
