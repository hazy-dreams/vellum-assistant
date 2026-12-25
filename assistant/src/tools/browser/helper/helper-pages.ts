/**
 * The pages browsing helpers work on. A page outlives its helper, so the
 * assistant can check the result on it and send another helper back to it.
 *
 * The page's reference doubles as its browser session name, which is how
 * `assistant browser --session <reference>` reaches the same page.
 */

import { randomUUID } from "node:crypto";

import { browserManager } from "../browser-manager.js";
import { browserCliConversationKey } from "../session-key.js";

/** How long a page no helper has used stays open. */
const UNUSED_PAGE_MS = 24 * 60 * 60 * 1000;

interface HelperPage {
  /** The helper working on the page now. */
  conversationId?: string;
  lastUsedAt: number;
}

const pages = new Map<string, HelperPage>();

export function createHelperPage(): string {
  const reference = `browse-${randomUUID()}`;
  pages.set(reference, { lastUsedAt: Date.now() });
  return reference;
}

export type HelperPageState = "open" | "busy" | "gone";

export function helperPageState(reference: string): HelperPageState {
  const page = pages.get(reference);
  if (page?.conversationId) {
    return "busy";
  }
  return page && browserManager.hasPage(browserCliConversationKey(reference))
    ? "open"
    : "gone";
}

export function assignHelperPage(
  reference: string,
  conversationId: string,
): void {
  pages.set(reference, { conversationId, lastUsedAt: Date.now() });
}

export function releaseHelperPage(reference: string): void {
  pages.set(reference, { lastUsedAt: Date.now() });
}

/** The page the helper running in this conversation works on. */
export function findHelperPage(conversationId: string): string | undefined {
  for (const [reference, page] of pages) {
    if (page.conversationId === conversationId) {
      return reference;
    }
  }
  return undefined;
}

export async function closeUnusedHelperPages(): Promise<void> {
  const cutoff = Date.now() - UNUSED_PAGE_MS;
  for (const [reference, page] of pages) {
    if (!page.conversationId && page.lastUsedAt < cutoff) {
      pages.delete(reference);
      await browserManager.closeSessionPage(
        browserCliConversationKey(reference),
      );
    }
  }
}

/** What the assistant is told about the page once its helper stops. */
export function helperPageNote(reference: string): string {
  if (!browserManager.hasPage(browserCliConversationKey(reference))) {
    return "It left no page open.";
  }
  const command = `assistant browser --browser-mode local --session ${reference}`;
  return [
    "The page is still open. Check the result on it before you rely on it or report it:",
    `  ${command} extract`,
    "Other browser commands work on it the same way.",
    `To send a helper back to it, call browse with page "${reference}".`,
    `Once nobody needs the page, close it with: ${command} close`,
  ].join("\n");
}
