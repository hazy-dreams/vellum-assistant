import { describe, expect, test } from "bun:test";

import { isFinalOrderButton } from "../order-guard.js";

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
