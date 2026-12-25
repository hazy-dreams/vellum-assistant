/**
 * Reads the live page and renders it in pieces small enough to keep in a
 * conversation, with a way to reach the rest.
 */

import { z } from "zod";

import type { BrowserOperationContext } from "../../browser/types.js";
import { wrapUntrustedContent } from "../../security/untrusted-content.js";
import { getLogger } from "../../util/logger.js";
import { truncate } from "../../util/truncate.js";
import { safeStringSlice } from "../../util/unicode.js";
import { sanitizeUrlStringForOutput } from "../network/url-safety.js";
import { browserManager } from "./browser-manager.js";
import {
  type AxSnapshotElement,
  formatAxElement,
  formatAxSnapshot,
  transformAxTree,
} from "./cdp-client/accessibility-snapshot.js";
import {
  evaluateExpression,
  getCurrentUrl,
  getPageTitle,
} from "./cdp-client/cdp-dom-helpers.js";
import { CdpError } from "./cdp-client/errors.js";
import type { CdpClient } from "./cdp-client/types.js";
import { savePage } from "./saved-pages.js";

const log = getLogger("page-view");

/** Page text or elements returned in one result. */
export const PAGE_PIECE_CHARS = 12_000;

/** Split of one result between text and elements when it carries both. */
const PAGE_TEXT_CHARS = 6_000;
const PAGE_ELEMENTS_CHARS = 6_000;

/** Cap on what is read out of one page, and on the file it is saved to. */
const MAX_PAGE_CHARS = 1_000_000;

/** Room for the URL, title and count around a piece. */
const PIECE_HEADER_CHARS = 2_000;

/** Lines shown around a match, so a price keeps the name above it. */
export const QUERY_CONTEXT_LINES = 2;

const MAX_DATES = 100;
const MAX_DATE_TEXT_CHARS = 100;

/**
 * Maximum length of a page-authored URL or title echoed into a tool
 * result. The page controls both (`history.pushState` to a megabyte-long
 * URL), so unbounded they could crowd out the content that follows.
 */
export const MAX_PAGE_HEADER_CHARS = 500;

/** Read the current page URL, credential-stripped and length-bounded. */
export async function readPageUrl(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<string> {
  const url = sanitizeUrlStringForOutput(await getCurrentUrl(cdp, signal));
  return truncate(url, MAX_PAGE_HEADER_CHARS);
}

/** Read the current page title, length-bounded. */
export async function readPageTitle(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<string> {
  return truncate(await getPageTitle(cdp, signal), MAX_PAGE_HEADER_CHARS);
}

/**
 * Fence page-derived text before it reaches the model.
 *
 * Everything a browser tool reads out of a live page (titles, accessible
 * names, body text, link labels, form-field labels) is authored by
 * whoever controls that page, so it carries the same prompt-injection risk
 * as an inbound email or a fetched web page. `wrapUntrustedContent` marks
 * it as third-party data, escapes attempts to close the fence from inside,
 * and caps its size.
 */
export function fencePageContent(
  content: string,
  pageUrl: string,
  maxChars?: number,
): string {
  return wrapUntrustedContent(content, {
    source: "web",
    sourceDetail: pageUrl,
    ...(maxChars === undefined ? {} : { maxChars }),
  });
}

/** The key a browser session's page and snapshot are stored under. */
export function snapshotConversationId(
  context: BrowserOperationContext,
): string {
  return context.cdpClient?.conversationId ?? context.conversationId;
}

// ── Pieces ───────────────────────────────────────────────────────────

export interface PieceOptions {
  /** Keep only lines containing this text, ignoring case. */
  query?: string;
  /** Character to start from. */
  offset?: number;
}

export interface Piece {
  text: string;
  /** True when `text` is the whole content. */
  complete: boolean;
  /** Says what was left out and how to reach it. */
  note?: string;
}

function linesMatching(
  content: string,
  query: string,
  contextLines: number,
): string {
  const lines = content.split("\n");
  const needle = query.toLowerCase();
  const kept: string[] = [];
  let lastKept = -1;
  let showUntil = -1;
  lines.forEach((line, index) => {
    if (line.toLowerCase().includes(needle)) {
      for (
        let before = Math.max(lastKept + 1, index - contextLines);
        before < index;
        before += 1
      ) {
        if (kept.length > 0 && before > lastKept + 1) {
          kept.push("...");
        }
        kept.push(lines[before]!);
        lastKept = before;
      }
      showUntil = index + contextLines;
    }
    if (index <= showUntil) {
      if (contextLines > 0 && kept.length > 0 && index > lastKept + 1) {
        kept.push("...");
      }
      kept.push(line);
      lastKept = index;
    }
  });
  return kept.join("\n");
}

/** Cut one readable piece out of a page's text or element list. */
export function takePiece(
  content: string,
  { query, offset = 0 }: PieceOptions,
  maxChars: number,
  contextLines = 0,
): Piece {
  const body = query ? linesMatching(content, query, contextLines) : content;
  if (query && !body) {
    return {
      text: "",
      complete: false,
      note: `Nothing on this page matches "${query}".`,
    };
  }
  const start = Math.min(Math.max(0, Math.floor(offset)), body.length);
  let end = Math.min(start + maxChars, body.length);
  if (end < body.length) {
    const lineEnd = body.lastIndexOf("\n", end);
    if (lineEnd > start) {
      end = lineEnd;
    }
  }
  const text = safeStringSlice(body, start, end);
  if (end < body.length) {
    return {
      text,
      complete: false,
      note: `Showing characters ${start} to ${end} of ${body.length}. Continue with offset ${end}${query ? "" : ", or use query to find a word or phrase"}.`,
    };
  }
  return { text, complete: start === 0 && !query };
}

export function pieceOptions(input: Record<string, unknown>): PieceOptions {
  return {
    ...(typeof input.query === "string" && input.query.trim()
      ? { query: input.query.trim() }
      : {}),
    ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
  };
}

/** Save the full page and name the file, unless a helper is reading it. */
export function savedPageNote(
  content: string,
  pageUrl: string,
  context: BrowserOperationContext,
): string {
  if (context.browsingHelper) {
    return "";
  }
  const path = savePage(
    snapshotConversationId(context),
    fencePageContent(content, pageUrl, MAX_PAGE_CHARS + PIECE_HEADER_CHARS),
  );
  return path ? ` Full version: ${path}` : "";
}

// ── Reading ──────────────────────────────────────────────────────────

/**
 * Identify the loaded document. Every page load gets a new id, including
 * reloads of the same address. Undefined when the browser doesn't say.
 */
export async function readDocumentId(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const tree = await cdp.send<{
      frameTree?: { frame?: { loaderId?: string } };
    }>("Page.getFrameTree", {}, signal);
    return tree?.frameTree?.frame?.loaderId;
  } catch {
    return undefined;
  }
}

/** Read the page's interactive elements in document order. */
export async function readElements(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<{ elements: AxSnapshotElement[]; nodes: Map<string, number> }> {
  await cdp.send("Accessibility.enable", {}, signal);
  const rawTree = await cdp.send("Accessibility.getFullAXTree", {}, signal);
  const { elements, selectorMap } = transformAxTree(rawTree);
  return { elements, nodes: selectorMap };
}

/** Read the page's visible text, without runs of blank lines. */
export async function readPageText(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<string> {
  const text = await evaluateExpression<unknown>(
    cdp,
    "document.body?.innerText ?? ''",
    {},
    signal,
  );
  if (typeof text !== "string") {
    return "";
  }
  return safeStringSlice(text, 0, MAX_PAGE_CHARS)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const DATES_EXPRESSION = `(() => {
  const clean = (text) => (text || '').replace(/\\s+/g, ' ').trim();
  return Array.from(document.querySelectorAll('[datetime]'))
    .filter((el) => el.getClientRects().length > 0)
    .slice(0, ${MAX_DATES})
    .map((el) => ({
      date: clean(el.getAttribute('datetime')),
      text: clean(el.innerText),
      near: clean(el.parentElement && el.parentElement.innerText),
    }));
})()`;

const PageDatesSchema = z.array(
  z.object({ date: z.string(), text: z.string(), near: z.string() }),
);

/**
 * Exact dates a page keeps in its HTML while showing something shorter,
 * such as "3 days ago".
 */
export async function readPageDates(
  cdp: CdpClient,
  signal?: AbortSignal,
): Promise<string[]> {
  const parsed = PageDatesSchema.safeParse(
    await evaluateExpression(cdp, DATES_EXPRESSION, {}, signal),
  );
  if (!parsed.success) {
    return [];
  }
  return parsed.data
    .filter(({ date, text }) => date && date !== text)
    .slice(0, MAX_DATES)
    .map(({ date, text, near }) => {
      const label = text || near;
      const context = text && near !== text ? ` (${near})` : "";
      return truncate(
        `${label || "(no text)"}: ${date}${context}`,
        MAX_DATE_TEXT_CHARS * 2,
      );
    });
}

/** Text shorter than this usually means the page is still filling in. */
const THIN_PAGE_CHARS = 200;

function settleExpression(quietMs: number, maxMs: number): string {
  return `new Promise((resolve) => {
  let timer;
  const finish = () => {
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(limit);
    resolve(true);
  };
  const ready = () =>
    document.readyState === 'complete' &&
    (document.body?.innerText ?? '').trim().length >= ${THIN_PAGE_CHARS};
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (ready() ? finish() : wait()), ${quietMs});
  };
  const observer = new MutationObserver(wait);
  const limit = setTimeout(finish, ${maxMs});
  observer.observe(document, { subtree: true, childList: true, characterData: true });
  wait();
})`;
}

/**
 * Wait until the page stops changing, or `maxMs` passes. A navigation
 * replaces the page mid-wait and fails the evaluate, so the wait restarts on
 * the new page.
 */
export async function waitForPageToSettle(
  cdp: CdpClient,
  maxMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return;
    }
    try {
      await evaluateExpression(
        cdp,
        settleExpression(400, remaining),
        {},
        signal,
      );
      return;
    } catch (err) {
      if (!(err instanceof CdpError) || err.code !== "cdp_error") {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

// ── Views ────────────────────────────────────────────────────────────

function withoutHash(url: string): string {
  return url.split("#", 1)[0]!;
}

/**
 * Describe the page: its text, then its elements. With `changesOnly`, a page
 * that is still the one last shown is described by the lines that are new
 * since then.
 */
export async function describePage(
  cdp: CdpClient,
  context: BrowserOperationContext,
  { changesOnly = false }: { changesOnly?: boolean } = {},
): Promise<string> {
  const { signal } = context;
  const sessionKey = snapshotConversationId(context);
  const previous = browserManager.getSnapshot(sessionKey);

  const documentId = await readDocumentId(cdp, signal);
  const url = await readPageUrl(cdp, signal);
  const title = await readPageTitle(cdp, signal);
  const text = await readPageText(cdp, signal);
  const { elements, nodes } = await readElements(cdp, signal);

  const textLines = text.split("\n");
  const elementLines = elements.map(formatAxElement);
  browserManager.storeSnapshotBackendNodeMap(sessionKey, nodes, {
    documentId,
    url,
    lines: new Set([...textLines, ...elementLines]),
  });

  const seen =
    changesOnly &&
    previous?.lines &&
    previous.url !== undefined &&
    previous.documentId === documentId &&
    withoutHash(previous.url) === withoutHash(url)
      ? previous.lines
      : null;
  if (seen) {
    const isNew = (line: string) => line.trim() !== "" && !seen.has(line);
    const newText = textLines.filter(isNew);
    const newElements = elementLines.filter(isNew);
    if (newText.length === 0 && newElements.length === 0) {
      return "Nothing new showed up on the page.";
    }
    return renderPage({
      heading: "New or changed on the page:",
      text: newText.join("\n"),
      elements: newElements.join("\n"),
      url,
      changesOnly: true,
    });
  }

  const full = formatAxSnapshot(
    { elements },
    { url, title },
    elementLines.join("\n"),
  );
  return renderPage({
    heading: `Page: ${title || "(no title)"}\nAddress: ${url}`,
    text: text || "(no text yet)",
    elements: elementLines.join("\n") || "(no interactive elements)",
    url,
    savedPage: () => savedPageNote(`${full}\n\n${text}`, url, context),
  });
}

function renderPage({
  heading,
  text,
  elements,
  url,
  changesOnly = false,
  savedPage,
}: {
  heading: string;
  text: string;
  elements: string;
  url: string;
  /** Offsets count from the start of the page, so they don't fit changes. */
  changesOnly?: boolean;
  savedPage?: () => string;
}): string {
  const textPiece = takePiece(text, {}, PAGE_TEXT_CHARS);
  const elementPiece = takePiece(elements, {}, PAGE_ELEMENTS_CHARS);
  const sections = [heading];
  if (textPiece.text) {
    sections.push(`Text:\n${textPiece.text}`);
  }
  if (elementPiece.text) {
    sections.push(`Elements:\n${elementPiece.text}`);
  }
  const notes: string[] = [];
  if (changesOnly && !(textPiece.complete && elementPiece.complete)) {
    notes.push(
      "More changed than fits here. Read the whole page with extract (text) or snapshot (elements), or find something on it with query.",
    );
  } else if (!changesOnly) {
    if (!textPiece.complete) {
      notes.push(`Text cut short; read more with extract. ${textPiece.note}`);
    }
    if (!elementPiece.complete) {
      notes.push(
        `Elements cut short; see more with snapshot. ${elementPiece.note}`,
      );
    }
  }
  if (notes.length > 0 && savedPage) {
    notes[notes.length - 1] += savedPage();
  }
  return [
    fencePageContent(
      sections.join("\n\n"),
      url,
      PAGE_PIECE_CHARS + PIECE_HEADER_CHARS,
    ),
    ...notes,
  ].join("\n");
}

/** Fence for one piece of a page, with room for its header lines. */
export function fencePiece(content: string, url: string): string {
  return fencePageContent(content, url, PAGE_PIECE_CHARS + PIECE_HEADER_CHARS);
}

/** Describe the page for a result that must not fail because of it. */
export async function tryDescribePage(
  cdp: CdpClient,
  context: BrowserOperationContext,
  options?: { changesOnly?: boolean },
): Promise<string> {
  try {
    return await describePage(cdp, context, options);
  } catch (err) {
    log.debug({ err }, "Could not describe the page");
    return "The page couldn't be read yet. Take a snapshot to see it.";
  }
}
