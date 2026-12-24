import { describe, expect, test } from "bun:test";

import {
  FALLBACK_TURN_TRUST,
  resolveTrustClass,
} from "../daemon/trust-context.js";
import type { TrustContext } from "../daemon/trust-context-types.js";

describe("resolveTrustClass", () => {
  test("returns the resolved actor's class", () => {
    expect(
      resolveTrustClass({ trustClass: "trusted_contact" } as TrustContext),
    ).toBe("trusted_contact");
  });

  test("returns 'unknown' when no actor was resolved", () => {
    expect(resolveTrustClass(undefined)).toBe("unknown");
  });

  test("the fallback snapshot stays unknown", () => {
    // conversation-tool-setup substitutes FALLBACK_TURN_TRUST when no per-turn
    // snapshot was captured, so a missing snapshot must not grant trust.
    expect(resolveTrustClass(FALLBACK_TURN_TRUST)).toBe("unknown");
  });
});
