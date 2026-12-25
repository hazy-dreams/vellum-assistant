/**
 * What the model sends to `browse` and `browser`. Kept apart from the tools
 * so the shared schema list can load without the code that runs them.
 */

import { z } from "zod";

import type { BrowserOperation } from "../../../browser/types.js";
import { nullAsOmitted } from "../../shared/zod-tool-schema.js";

export const browseInputSchema = z.looseObject({
  task: nullAsOmitted(
    z
      .string()
      .describe(
        "What to do or find out, with every detail it needs: the site if it matters, names, sizes, dates, limits, and what to report back. The helper sees only this.",
      ),
  ),
  page: nullAsOmitted(
    z
      .string()
      .describe(
        'Continue on the page an earlier helper left open: its "browse-..." reference.',
      ),
  ),
  activity: z
    .string()
    .describe(
      "Brief non-technical explanation of what you are doing and why, shown as a status update.",
    )
    .optional()
    .catch(undefined),
});

const HELPER_ACTIONS = [
  "navigate",
  "click",
  "type",
  "press_key",
  "select_option",
  "scroll",
  "hover",
  "wait_for",
  "snapshot",
  "extract",
  "screenshot",
  "wait_for_download",
] as const satisfies readonly BrowserOperation[];

export const browserInputSchema = z.looseObject({
  action: z.enum(HELPER_ACTIONS),
  url: nullAsOmitted(z.string().describe("navigate: the address to open.")),
  element_id: nullAsOmitted(
    z
      .string()
      .describe(
        'click, type, press_key, select_option, scroll, hover: the id shown before the element, such as "e42".',
      ),
  ),
  text: nullAsOmitted(
    z
      .string()
      .describe("type: the text to type. wait_for: the text to wait for."),
  ),
  clear_first: nullAsOmitted(
    z
      .boolean()
      .describe("type: replace what the field holds. Defaults to true."),
  ),
  press_enter: nullAsOmitted(
    z.boolean().describe("type: press Enter afterwards."),
  ),
  key: nullAsOmitted(
    z.string().describe('press_key: a key such as "Enter" or "ArrowDown".'),
  ),
  value: nullAsOmitted(
    z.string().describe("select_option: the option's value."),
  ),
  label: nullAsOmitted(
    z.string().describe("select_option: the option's visible text."),
  ),
  direction: nullAsOmitted(
    z.enum(["up", "down", "left", "right"]).describe("scroll: which way."),
  ),
  amount: nullAsOmitted(
    z.number().describe("scroll: pixels. Defaults to 500."),
  ),
  duration: nullAsOmitted(
    z.number().describe("wait_for: milliseconds to wait."),
  ),
  query: nullAsOmitted(
    z
      .string()
      .describe(
        "snapshot, extract: only show elements or lines containing this text.",
      ),
  ),
  offset: nullAsOmitted(
    z
      .number()
      .describe(
        "snapshot, extract: character to read on from, as given by the last result.",
      ),
  ),
  include_links: nullAsOmitted(
    z.boolean().describe("extract: list the page's links too."),
  ),
  full_page: nullAsOmitted(
    z.boolean().describe("screenshot: capture the whole page."),
  ),
});
