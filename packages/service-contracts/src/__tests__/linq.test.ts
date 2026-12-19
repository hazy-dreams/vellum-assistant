import { describe, expect, test } from "bun:test";

import { canonicalHandle, isDirectLinqChat, type LinqChat } from "../linq.js";

const LINE = "+12025550100";
const OWNER = "+12025550123";

function chat(overrides: Partial<LinqChat> = {}): LinqChat {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    is_group: false,
    handles: [
      { handle: LINE, is_me: true, status: "active" },
      { handle: OWNER, is_me: false, status: "active" },
    ],
    ...overrides,
  };
}

describe("canonicalHandle", () => {
  test("keeps E.164 numbers and strips formatting", () => {
    expect(canonicalHandle(OWNER)).toBe(OWNER);
    expect(canonicalHandle(" +1 (202) 555-0123 ")).toBe(OWNER);
  });

  test("lowercases Apple ID emails", () => {
    expect(canonicalHandle("User@example.com")).toBe("user@example.com");
  });

  test("refuses shapes it cannot vouch for rather than guessing", () => {
    for (const raw of ["2025550123", "+0123", "not a handle", ""]) {
      expect(canonicalHandle(raw)).toBeUndefined();
    }
  });
});

describe("isDirectLinqChat", () => {
  test("accepts exactly the line and the owner", () => {
    expect(isDirectLinqChat(chat(), LINE, OWNER)).toBe(true);
  });

  test("refuses anything else", () => {
    const [line, owner] = chat().handles;
    const refused: LinqChat[] = [
      chat({ is_group: true }),
      chat({ handles: [line!] }),
      chat({ handles: [line!, owner!, { handle: "+12025550199" }] }),
      chat({ handles: [line!, { ...owner!, handle: "+12025550199" }] }),
      chat({ handles: [line!, { ...owner!, status: "left" }] }),
      chat({ handles: [{ ...line!, is_me: false }, owner!] }),
    ];
    for (const candidate of refused) {
      expect(isDirectLinqChat(candidate, LINE, OWNER)).toBe(false);
    }
    expect(isDirectLinqChat(chat(), LINE, LINE)).toBe(false);
  });
});
