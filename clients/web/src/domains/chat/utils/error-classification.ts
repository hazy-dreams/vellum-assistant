export interface ChatErrorLike {
  code?: string;
  errorCategory?: string;
  /**
   * When set to "modal" the error is rendered as a blocking dialog instead
   * of an inline banner. Suppress the generic inline Notice in that case.
   */
  displayAs?: "inline" | "modal";
}

const PROVIDER_BILLING_CODE = "PROVIDER_BILLING";
const PROVIDER_NOT_CONFIGURED_CODE = "PROVIDER_NOT_CONFIGURED";
const MANAGED_KEY_INVALID_CODE = "MANAGED_KEY_INVALID";
const PROVIDER_BILLING_CATEGORY = "provider_billing";

/**
 * Whether the user's own provider account or key is out of credit, which the
 * composer surfaces as its billing banner. The category decides when present
 * (suffix match, so namespaced categories classify too); a bare
 * `PROVIDER_BILLING` code with no category also classifies.
 */
export function isProviderBillingChatError(
  error: ChatErrorLike | null | undefined,
): boolean {
  if (!error) {
    return false;
  }
  if (!error.errorCategory) {
    return error.code === PROVIDER_BILLING_CODE;
  }
  return error.errorCategory.endsWith(PROVIDER_BILLING_CATEGORY);
}

export function shouldSuppressGenericChatErrorNotice(
  error: ChatErrorLike | null | undefined,
): boolean {
  return (
    isProviderBillingChatError(error) ||
    error?.code === PROVIDER_NOT_CONFIGURED_CODE ||
    error?.displayAs === "modal"
  );
}

export function shouldShowGenericChatErrorNotice(
  error: ChatErrorLike | null | undefined,
): boolean {
  return !!error && !shouldSuppressGenericChatErrorNotice(error);
}

export function isManagedCredentialChatError(
  error: ChatErrorLike | null | undefined,
): boolean {
  return error?.code === MANAGED_KEY_INVALID_CODE;
}
