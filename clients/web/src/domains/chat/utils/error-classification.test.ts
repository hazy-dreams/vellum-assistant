import { describe, expect, test } from "bun:test";

import {
  isManagedCredentialChatError,
  isProviderBillingChatError,
  shouldShowGenericChatErrorNotice,
  shouldSuppressGenericChatErrorNotice,
} from "@/domains/chat/utils/error-classification";

describe("chat error classification", () => {
  test("classifies a provider_billing category as the user's own key out of credit", () => {
    const error = {
      code: "PROVIDER_BILLING",
      errorCategory: "provider_billing",
    };

    expect(isProviderBillingChatError(error)).toBe(true);
    expect(shouldSuppressGenericChatErrorNotice(error)).toBe(true);
    expect(shouldShowGenericChatErrorNotice(error)).toBe(false);
  });

  test("matches a namespaced provider_billing category suffix", () => {
    expect(
      isProviderBillingChatError({ errorCategory: "llm.provider_billing" }),
    ).toBe(true);
  });

  test("classifies a bare PROVIDER_BILLING code with no category", () => {
    expect(isProviderBillingChatError({ code: "PROVIDER_BILLING" })).toBe(true);
  });

  test("the category wins over the code when both are present", () => {
    const error = {
      code: "PROVIDER_BILLING",
      errorCategory: "credits_exhausted",
    };

    expect(isProviderBillingChatError(error)).toBe(false);
    expect(shouldShowGenericChatErrorNotice(error)).toBe(true);
  });

  test("rejects absent input", () => {
    expect(isProviderBillingChatError(null)).toBe(false);
    expect(isProviderBillingChatError(undefined)).toBe(false);
  });

  test("classifies non-billing provider API errors as generic notices", () => {
    const error = {
      code: "PROVIDER_API_ERROR",
      errorCategory: "provider_api_error",
    };

    expect(isProviderBillingChatError(error)).toBe(false);
    expect(shouldSuppressGenericChatErrorNotice(error)).toBe(false);
    expect(shouldShowGenericChatErrorNotice(error)).toBe(true);
  });

  test("routes managed key failures through the generic Doctor-capable notice", () => {
    const error = {
      code: "MANAGED_KEY_INVALID",
      errorCategory: "managed_key_invalid",
    };

    expect(isManagedCredentialChatError(error)).toBe(true);
    expect(shouldSuppressGenericChatErrorNotice(error)).toBe(false);
    expect(shouldShowGenericChatErrorNotice(error)).toBe(true);
  });

  test("suppresses inline notice when displayAs is modal", () => {
    // secret_blocked from a fresh new-conversation POST is surfaced as a
    // dialog, not an inline banner. The inline Notice must stay hidden so
    // the dialog is the only visible error surface.
    const error = {
      code: "secret_blocked",
      displayAs: "modal" as const,
    };

    expect(shouldSuppressGenericChatErrorNotice(error)).toBe(true);
    expect(shouldShowGenericChatErrorNotice(error)).toBe(false);
  });

  test("does not suppress inline notice when displayAs is inline or absent", () => {
    expect(shouldSuppressGenericChatErrorNotice({ displayAs: "inline" })).toBe(
      false,
    );
    expect(shouldSuppressGenericChatErrorNotice({})).toBe(false);
    expect(
      shouldShowGenericChatErrorNotice({ code: "X", displayAs: "inline" }),
    ).toBe(true);
  });
});
