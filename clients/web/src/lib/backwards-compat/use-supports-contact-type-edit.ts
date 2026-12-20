/**
 * Backwards-compat gate: marking a contact as a human or an AI.
 *
 * Old behavior (< MIN_VERSION): the gateway refuses `contactType: "assistant"`
 * on `POST /v1/contacts` unless connection details come with it, so saving the
 * choice would fail with a 400. The contact's details hide the choice and the
 * client never sends a type.
 *
 * New behavior (>= MIN_VERSION): the type saves on its own, and the details
 * offer Human or AI.
 *
 * Reading needs no gate: every assistant already reports a contact's type.
 */
import { useAssistantSupports } from "./utils";

/** The commit that accepts the type on its own. Release 1.0.9 stays below. */
export const MIN_VERSION = "1.0.9-dev.202612200113.e665676";

/** Whether this assistant can save a contact's type. */
export function useSupportsContactTypeEdit(): boolean {
  return useAssistantSupports(MIN_VERSION);
}
