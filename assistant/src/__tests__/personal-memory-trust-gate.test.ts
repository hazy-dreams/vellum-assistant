/**
 * Security regression test for the personal-memory trust gate: only a turn
 * whose actor resolved to the guardian may read the guardian's memory. Every
 * other actor, and a turn with no resolved actor, is denied.
 */
import { describe, expect, test } from "bun:test";

import {
  FALLBACK_TURN_TRUST,
  isPersonalMemoryAllowed,
} from "../daemon/trust-context.js";
import type { TrustContext } from "../daemon/trust-context-types.js";
import type { TrustClass } from "../runtime/actor-trust-resolver.js";

function slack(trustClass: TrustClass): TrustContext {
  return { sourceChannel: "slack", trustClass };
}

describe("isPersonalMemoryAllowed", () => {
  test("blocks personal memory for a non-guardian Slack actor", () => {
    expect(isPersonalMemoryAllowed(slack("trusted_contact"))).toBe(false);
    expect(isPersonalMemoryAllowed(slack("unknown"))).toBe(false);
    expect(isPersonalMemoryAllowed(slack("unverified_contact"))).toBe(false);
  });

  test("allows personal memory for the guardian", () => {
    expect(isPersonalMemoryAllowed(slack("guardian"))).toBe(true);
  });

  test("blocks personal memory when no actor was resolved", () => {
    expect(isPersonalMemoryAllowed(undefined)).toBe(false);
  });

  test("blocks personal memory for the fail-closed fallback trust", () => {
    // `{vellum, unknown}` is FALLBACK_TURN_TRUST, not an internal flow: it is
    // what the daemon substitutes when no per-turn actor was captured. Its own
    // contract is to bias to `unknown` "so a missing snapshot cannot
    // accidentally grant elevated trust", and every other consumer treats it
    // as low-trust and never guardian. Personal memory is elevated trust, so
    // the gate has to agree with them.
    expect(isPersonalMemoryAllowed(FALLBACK_TURN_TRUST)).toBe(false);
    // And a resolved non-guardian is denied on the console for the same
    // reason: a surface is not an actor.
    expect(
      isPersonalMemoryAllowed({
        sourceChannel: "vellum",
        trustClass: "unverified_contact",
      }),
    ).toBe(false);
  });
});
