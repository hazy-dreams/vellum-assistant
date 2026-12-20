import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";

import {
  MIN_VERSION,
  useSupportsContactTypeEdit,
} from "@/lib/backwards-compat/use-supports-contact-type-edit";
import { useAssistantIdentityStore } from "@/stores/assistant-identity-store";

afterEach(() => {
  cleanup();
  useAssistantIdentityStore.getState().clearIdentity();
});

describe("useSupportsContactTypeEdit", () => {
  test.each([
    [null, false],
    ["1.0.8", false],
    ["1.0.9", false],
    [MIN_VERSION, true],
    ["1.0.10", true],
    ["1.1.0", true],
  ])("version %p reads as %p", (version, supported) => {
    useAssistantIdentityStore.getState().setIdentity("test-asst", version);
    const { result } = renderHook(() => useSupportsContactTypeEdit());
    expect(result.current).toBe(supported);
  });
});
