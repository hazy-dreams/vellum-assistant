import { describe, expect, test } from "bun:test";

import type { CdpClient } from "../../cdp-client/types.js";
import { isFinalOrderButton, readClickedButton } from "../order-guard.js";

describe("isFinalOrderButton", () => {
  test.each([
    "Place order",
    "Place your order",
    "Submit Order",
    "Complete purchase",
    "Complete booking",
    "Confirm and pay",
    "Agree & Pay",
    "Buy now",
    "Buy it now",
    "Pay",
    "Pay now",
    "Pay $42.10",
    "Pay US$42.10",
    "Pay with PayPal",
    "Start my paid membership",
  ])("stops at %s", (name) => {
    expect(isFinalOrderButton(name)).toBe(true);
  });

  test.each([
    "",
    "Add to cart",
    "Checkout",
    "Proceed to checkout",
    "Continue to payment",
    "Continue",
    "Your orders",
    "Track order",
    "Order history",
    "Payment methods",
    "Sort by price: $10 to $20",
    "Select flight, $128",
    "Review order",
    "Pay bills",
    "Buy a gift card",
    "Search",
  ])("lets %s through", (name) => {
    expect(isFinalOrderButton(name)).toBe(false);
  });
});

describe("readClickedButton", () => {
  /** Runs the page script against a stand-in for the clicked button. */
  function clicked(
    attributes: Record<string, string>,
    innerText: string,
    iconText?: string,
  ) {
    const button = {
      nodeType: 1,
      tagName: "BUTTON",
      title: attributes.title ?? "",
      innerText,
      getAttribute: (name: string) => attributes[name] ?? null,
      matches: () => false,
      closest: () => button,
      getRootNode: () => ({
        getElementById: (id: string) =>
          id === "pay-label" ? { textContent: "Pay" } : null,
      }),
      querySelectorAll: () =>
        iconText ? [{ getAttribute: () => null, textContent: iconText }] : [],
    };
    const cdp = {
      send: async (method: string, params: Record<string, unknown>) => {
        if (method === "DOM.resolveNode") {
          return { object: { objectId: "button" } };
        }
        const run = new Function(
          "Node",
          `return (${params.functionDeclaration as string})`,
        )({ ELEMENT_NODE: 1 });
        return { result: { value: run.call(button, false) } };
      },
    } as unknown as CdpClient;
    return readClickedButton(cdp, 1);
  }

  test.each([
    [{ "aria-label": "Pay" }, "Pay"],
    [{ title: "Pay" }, "Pay"],
    [{ "aria-label": "Total $42.10" }, " Pay\n"],
    [{ "aria-labelledby": "missing pay-label" }, ""],
  ])("finds the order button behind %j and %j", async (attributes, text) => {
    expect(isFinalOrderButton(await clicked(attributes, text))).toBe(true);
  });

  test("finds an order button named only by its icon", async () => {
    expect(isFinalOrderButton(await clicked({}, "", "Pay"))).toBe(true);
  });

  test("doesn't read two harmless names as one order", async () => {
    const names = await clicked({ "aria-label": "Payment" }, "Now");
    expect(isFinalOrderButton(names)).toBe(false);
  });
});
