import { truncate } from "../../util/truncate.js";
import {
  evaluateExpression,
  getCurrentUrl,
} from "./cdp-client/cdp-dom-helpers.js";
import type { CdpClient } from "./cdp-client/types.js";

/**
 * Caps on the page-authored parts of a formatted challenge — the service
 * name and each field label are read from the DOM, so a hostile login
 * page could otherwise make the formatted challenge arbitrarily long.
 */
const MAX_LABEL_CHARS = 80;
const MAX_FIELDS = 12;

export type AuthChallengeType = "login" | "2fa" | "oauth_consent" | "captcha";

export interface AuthField {
  type: "email" | "password" | "code" | "approval";
  selector: string;
  label: string;
}

export interface AuthChallenge {
  type: AuthChallengeType;
  service?: string;
  fields: AuthField[];
  url: string;
}

// ── URL pattern matching ─────────────────────────────────────────────

interface ServicePattern {
  pattern: RegExp;
  service: string;
  /** When set, the URL pathname must also match this pattern for the service to be recognised. */
  pathPattern?: RegExp;
}

const SERVICE_PATTERNS: ServicePattern[] = [
  // Auth-subdomain services - hostname match is sufficient
  { pattern: /accounts\.google\.com/, service: "Google" },
  { pattern: /login\.microsoftonline\.com/, service: "Microsoft" },
  { pattern: /appleid\.apple\.com/, service: "Apple" },
  { pattern: /login\.salesforce\.com/, service: "Salesforce" },
  { pattern: /id\.atlassian\.com/, service: "Atlassian" },
  { pattern: /auth0\.com/, service: "Auth0" },
  { pattern: /okta\.com/, service: "Okta" },
  // General-domain services - need both hostname AND path match
  {
    pattern: /github\.com/,
    service: "GitHub",
    pathPattern: /^\/(login|session)/,
  },
];

const GENERIC_AUTH_PATTERNS: RegExp[] = [
  /\/login\b/i,
  /\/signin\b/i,
  /\/sign-in\b/i,
  /\/auth\b/i,
  /\/oauth\b/i,
  /\/sso\b/i,
];

/**
 * Identify the service name from a URL. Returns undefined if no known
 * service is matched.
 */
export function identifyService(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  for (const { pattern, service, pathPattern } of SERVICE_PATTERNS) {
    if (pattern.test(parsed.hostname)) {
      if (pathPattern && !pathPattern.test(parsed.pathname)) {
        continue;
      }
      return service;
    }
  }
  return undefined;
}

/**
 * Check whether a URL matches a known auth-related path pattern.
 */
export function isAuthUrl(url: string): boolean {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return false;
  }
  // Known service URLs are always auth-related (respecting pathPattern when present)
  if (
    SERVICE_PATTERNS.some(
      ({ pattern, pathPattern }) =>
        pattern.test(parsedUrl.hostname) &&
        (!pathPattern || pathPattern.test(parsedUrl.pathname)),
    )
  ) {
    return true;
  }
  // Generic path patterns - match against pathname only to avoid false positives
  // from query parameters or fragments that happen to contain auth-related words.
  return GENERIC_AUTH_PATTERNS.some((p) => p.test(parsedUrl.pathname));
}

// ── DOM-based detection ──────────────────────────────────────────────

interface DomDetectionResult {
  type: AuthChallengeType;
  fields: AuthField[];
}

/**
 * JavaScript expression evaluated inside the page to detect auth-related
 * DOM elements. Returns a serialisable result or null.
 *
 * Only fields a person can see count, since pages keep sign-in forms hidden
 * behind a menu. Wording that also shows up on ordinary pages ("one-time
 * code" in an article, "Accept" on a cookie banner) counts only when the
 * address is a sign-in page or a matching field backs it up.
 */
function buildDomDetectExpression(isSignInUrl: boolean): string {
  return `((isSignInUrl) => {
  const visible = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };
  const all = (selector, root) => Array.from((root || document).querySelectorAll(selector)).filter(visible);
  const labelOf = (el, fallback) => el.getAttribute('aria-label') || el.getAttribute('placeholder') || fallback;
  const textOf = (el) => (el.value && el.tagName === 'INPUT' ? el.value : el.textContent || '').trim();
  const buttonSelector = 'button, input[type="submit"], [role="button"]';

  const passwords = all('input[type="password"]').map((el) =>
    el.getAttribute('name') === 'Passwd'
      ? { type: 'password', selector: 'input[type="password"][name="Passwd"]', label: 'Google password' }
      : { type: 'password', selector: 'input[type="password"]', label: labelOf(el, 'password') });

  const emailInputs = all('#identifierId, input[type="email"], input[name="email"], input[name="username"], input[autocomplete="username"]');
  const emails = emailInputs.map((el) =>
    el.id === 'identifierId'
      ? { type: 'email', selector: '#identifierId', label: 'Google email' }
      : { type: 'email', selector: el.id ? '#' + el.id : 'input[type="email"]', label: labelOf(el, 'email') });

  // ── 2FA / verification code inputs ─────────────────────────────
  const bodyText = (document.body && document.body.innerText) || '';
  const mentionsCode = /verification code|two.?factor|2fa|authenticator|one.?time (?:pass)?(?:code|word)|security code/i.test(bodyText);
  const codes = all('input[autocomplete="one-time-code"], input[name*="code" i], input[name*="otp" i], input[name*="token" i], input[id*="code" i], input[id*="otp" i]')
    .filter((el) => {
      if (el.autocomplete === 'one-time-code') return true;
      const name = (el.name || '') + ' ' + (el.id || '');
      return mentionsCode && !/zip|post|promo|coupon|country|area|discount|gift|voucher|card|cvc|cvv/i.test(name);
    })
    .map((el) => ({
      type: 'code',
      selector: el.id ? '#' + el.id : el.name ? 'input[name="' + el.name + '"]' : 'input[autocomplete="one-time-code"]',
      label: labelOf(el, 'verification code'),
    }));

  if (isSignInUrl) {
    const approvals = all(buttonSelector)
      .filter((el) => /^(allow|approve|grant access|authorize|accept|consent)$/i.test(textOf(el)))
      .map((el) => ({ type: 'approval', selector: el.id ? '#' + el.id : 'button', label: textOf(el) }));
    if (approvals.length > 0) {
      return { type: 'oauth_consent', fields: [...passwords, ...emails, ...codes, ...approvals] };
    }
  }
  if (codes.length > 0 && passwords.length === 0) {
    return { type: '2fa', fields: codes };
  }
  const signInForm = emailInputs.some((el) => {
    const root = el.form || (isSignInUrl ? document : null);
    const wording = isSignInUrl ? /^(sign in|log in|login|sign up|continue|next)$/i : /^(sign in|log in|login)$/i;
    return root && all(buttonSelector, root).some((button) => wording.test(textOf(button)));
  });
  if (passwords.length > 0 || signInForm) {
    return { type: 'login', fields: [...emails, ...passwords] };
  }
  if (isSignInUrl && mentionsCode) {
    return { type: '2fa', fields: [{ type: 'code', selector: '', label: 'verification code (text detected)' }] };
  }
  return null;
})(${isSignInUrl})`;
}

// ── CAPTCHA / Cloudflare detection ───────────────────────────────────

const READABLE_PAGE_CHARS = 1_000;

const CAPTCHA_DETECT_EXPRESSION = `(() => {
  // Cloudflare Turnstile / interstitial
  const title = document.title || '';
  if (/just a moment/i.test(title)) return true;

  const bodyText = (document.body && document.body.innerText) || '';
  if (/verify (?:that )?you are (?:a )?human|performing security verification|checking your browser|checking if the site connection is secure|press (?:&|and) hold/i.test(bodyText)) return true;

  // Cloudflare-specific DOM elements
  const cfSelectors = [
    '#challenge-running',
    '#challenge-stage',
    '.cf-turnstile',
    'iframe[src*="challenges.cloudflare.com"]',
    '#px-captcha',
    'iframe[src*="captcha-delivery.com"]',
  ];
  for (const sel of cfSelectors) {
    if (document.querySelector(sel)) return true;
  }

  // reCAPTCHA - only flag visible challenges, not invisible v3 scoring widgets.
  // The challenge iframe (api2/bframe) or a visible .g-recaptcha container indicates
  // an interactive CAPTCHA the user must solve.
  if (document.querySelector('iframe[src*="recaptcha/api2/bframe"]')) return true;
  const recaptchaContainer = document.querySelector('.g-recaptcha');
  if (recaptchaContainer) {
    const rect = recaptchaContainer.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }

  // hCaptcha - only flag when a visible challenge container is present
  const hcaptchaContainer = document.querySelector('#hcaptcha-container, .h-captcha');
  if (hcaptchaContainer) {
    const rect = hcaptchaContainer.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }

  // hCaptcha fallback - catch custom-rendered hCaptcha in arbitrary host elements
  // by looking for any visible hCaptcha iframe (check all, not just the first)
  const hcaptchaIframes = document.querySelectorAll('iframe[src*="hcaptcha"]');
  for (const iframe of hcaptchaIframes) {
    const rect = iframe.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }

  return false;
})()`;

/**
 * Detect whether the current page presents a CAPTCHA or Cloudflare
 * challenge that requires human interaction.
 *
 * Migrated to CDP: runs {@link CAPTCHA_DETECT_EXPRESSION} via
 * `Runtime.evaluate` and reads the current URL via
 * {@link getCurrentUrl}. Errors (including {@link CdpError}) are
 * swallowed and reported as "no challenge" so the caller can treat
 * this as best-effort detection.
 */
export async function detectCaptchaChallenge(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<AuthChallenge | null> {
  try {
    const isCaptcha = await evaluateExpression<boolean>(
      cdp,
      CAPTCHA_DETECT_EXPRESSION,
      {},
      signal,
    );
    if (isCaptcha) {
      const url = await getCurrentUrl(cdp, signal);
      return {
        type: "captcha",
        fields: [],
        url,
      };
    }
    return null;
  } catch {
    // Best-effort detection: swallow CdpError (aborted / disposed /
    // transport failures) and any other runtime error so a failed
    // probe is reported as "no challenge detected" instead of
    // bubbling up through navigation.
    return null;
  }
}

/**
 * True when a page shows enough text to be its real content. Human check
 * screens hold only a few sentences, while plenty of ordinary pages carry a
 * check for one form.
 */
export async function isPageReadable(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const length = await evaluateExpression<unknown>(
      cdp,
      "(document.body?.innerText ?? '').trim().length",
      {},
      signal,
    );
    return typeof length === "number" && length >= READABLE_PAGE_CHARS;
  } catch {
    return false;
  }
}

/**
 * Detect whether the current page presents an authentication challenge
 * (login form, 2FA prompt, or OAuth consent screen).
 *
 * Detection uses two complementary strategies:
 * 1. URL pattern matching against known auth providers.
 * 2. DOM inspection for login, 2FA, and consent UI elements.
 *
 * Returns an {@link AuthChallenge} if a challenge is detected, or `null`
 * if the page does not appear to be an auth page.
 *
 * Migrated to CDP: runs {@link buildDomDetectExpression} via
 * `Runtime.evaluate` and reads the current URL via
 * {@link getCurrentUrl}. Errors (including {@link CdpError}) are
 * swallowed and reported as "no challenge" so the caller can treat
 * this as best-effort detection.
 */
export async function detectAuthChallenge(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<AuthChallenge | null> {
  try {
    const currentUrl = await getCurrentUrl(cdp, signal);
    const service = identifyService(currentUrl);
    const urlIsAuth = isAuthUrl(currentUrl);

    // DOM-based detection via Runtime.evaluate
    const domResult = await evaluateExpression<DomDetectionResult | null>(
      cdp,
      buildDomDetectExpression(urlIsAuth),
      {},
      signal,
    );

    if (domResult) {
      return {
        type: domResult.type,
        service,
        fields: domResult.fields,
        url: currentUrl,
      };
    }

    // If the URL strongly suggests an auth page but the DOM didn't
    // yield specific fields, still report it as a generic login challenge.
    if (urlIsAuth) {
      return {
        type: "login",
        service,
        fields: [],
        url: currentUrl,
      };
    }

    return null;
  } catch {
    // If Runtime.evaluate throws (e.g. page closed, navigation,
    // aborted, disposed) — or any other CDP/transport failure — treat
    // as no challenge. Matches the pre-CDP best-effort semantics.
    return null;
  }
}

/**
 * Format an {@link AuthChallenge} into a human-readable string suitable
 * for appending to browser_navigate output.
 */
export function formatAuthChallenge(challenge: AuthChallenge): string {
  const serviceName = challenge.service
    ? `${truncate(challenge.service, MAX_LABEL_CHARS)} `
    : "";
  const typeLabel =
    challenge.type === "login"
      ? "login page"
      : challenge.type === "2fa"
        ? "2FA verification"
        : challenge.type === "captcha"
          ? "CAPTCHA verification"
          : "OAuth consent screen";

  const lines: string[] = [
    `\u26a0\ufe0f Auth challenge detected: ${serviceName}${typeLabel}`,
    `  Type: ${challenge.type}`,
  ];

  if (challenge.fields.length > 0) {
    const shown = challenge.fields.slice(0, MAX_FIELDS);
    const fieldDescs = shown
      .map((f) => `${truncate(f.label, MAX_LABEL_CHARS)} (${f.type})`)
      .join(", ");
    const omitted = challenge.fields.length - shown.length;
    lines.push(
      `  Fields: ${fieldDescs}${omitted > 0 ? ` (+${omitted} more)` : ""}`,
    );
  }

  return lines.join("\n");
}
