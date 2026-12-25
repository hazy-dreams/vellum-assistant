/**
 * Backstop for the helper's instruction to stop before paying. It reads the
 * name of the button an action would press and recognizes the usual English
 * wording for spending money or confirming an order.
 */

import { evaluateExpression } from "../cdp-client/cdp-dom-helpers.js";
import type { CdpClient } from "../cdp-client/types.js";

const FINAL_ORDER_PATTERNS = [
  /\b(place|submit|complete|confirm|finali[sz]e)\s+(and pay|(your |my |this |the )?(order|purchase|payment|booking|reservation|subscription|trip))\b/i,
  /\b(buy|pay|purchase|checkout)\s+(it\s+)?now\b/i,
  /^\W*pay\W*$/i,
  /\bpay\s+(with|and|for|via)\b/i,
  /\b(pay|order|purchase)\b\W*(US|CA|AU)?[$€£¥]\s?\d/i,
  /\b(agree|confirm|book|reserve|order|subscribe|continue)\s+(and|&)\s+pay\b/i,
  /\bstart\s+(my\s+|your\s+)?(paid\s+)?(subscription|membership)\b/i,
];

/** Takes a button's names, one per line, and judges each on its own. */
export function isFinalOrderButton(names: string): boolean {
  return names
    .split("\n")
    .some((name) => FINAL_ORDER_PATTERNS.some((pattern) => pattern.test(name)));
}

/**
 * Names the control an element belongs to. Enter in a form's field presses
 * the form's submit button, so for keys that button is named too.
 */
const NAME_BUTTON_FUNCTION = `function (element, viaKey) {
  const labelledBy = (el) => (el.getAttribute("aria-labelledby") || "").split(/\\s+/)
    .map((id) => (id && el.getRootNode().getElementById?.(id)?.textContent) || "").join(" ");
  const icons = (el) => [...el.querySelectorAll("img[alt], [aria-label], svg title")]
    .map((icon) => icon.getAttribute("aria-label") || icon.getAttribute("alt") || icon.textContent);
  const nameOf = (el) =>
    [labelledBy(el), el.getAttribute("aria-label"), el.innerText, el.tagName === "INPUT" && /^(submit|button|image)$/i.test(el.type) ? el.value || el.alt : "", el.title, ...icons(el)]
      .map((name) => (name || "").replace(/\\s+/g, " ").trim().slice(0, 200)).filter(Boolean).join("\\n");
  const control = element.closest("button, a, input, summary, [role=button], [role=link]");
  const isField = element.matches("textarea, select, [contenteditable]") ||
    (element.tagName === "INPUT" && !/^(submit|button|image|reset)$/i.test(element.type));
  if (isField) {
    if (!viaKey || element.tagName !== "INPUT" || !element.form) return "";
    const submit = [...element.form.elements].find((el) => /^(submit|image)$/i.test(el.type));
    return submit ? nameOf(submit) : "";
  }
  return control ? nameOf(control) : "";
}`;

/** The names of the button a click on this element would press, or "". */
export async function readClickedButton(
  cdp: CdpClient,
  backendNodeId: number,
  signal?: AbortSignal,
): Promise<string> {
  return readButton(cdp, backendNodeId, false, signal);
}

/**
 * The names of the button Enter or Space would press, on the given element or
 * else on whichever one has the focus.
 */
export async function readPressedButton(
  cdp: CdpClient,
  backendNodeId: number | null,
  signal?: AbortSignal,
): Promise<string> {
  if (backendNodeId !== null) {
    return readButton(cdp, backendNodeId, true, signal);
  }
  return evaluateExpression<string>(
    cdp,
    `(() => {
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      return focused ? (${NAME_BUTTON_FUNCTION})(focused, true) : "";
    })()`,
    {},
    signal,
  );
}

async function readButton(
  cdp: CdpClient,
  backendNodeId: number,
  viaKey: boolean,
  signal?: AbortSignal,
): Promise<string> {
  const { object } = await cdp.send<{ object?: { objectId?: string } }>(
    "DOM.resolveNode",
    { backendNodeId },
    signal,
  );
  if (!object?.objectId) {
    return "";
  }
  const { result } = await cdp.send<{ result?: { value?: string } }>(
    "Runtime.callFunctionOn",
    {
      objectId: object.objectId,
      functionDeclaration: `function (viaKey) {
        const element = this.nodeType === Node.ELEMENT_NODE ? this : this.parentElement;
        return element ? (${NAME_BUTTON_FUNCTION})(element, viaKey) : "";
      }`,
      arguments: [{ value: viaKey }],
      returnByValue: true,
    },
    signal,
  );
  return result?.value ?? "";
}
