export const HUMAN_VERIFICATION_GUIDANCE =
  "If a step requires human input, pause and hand the browser to the user so they can complete it.";

export const DESKTOP_HELP_GUIDANCE =
  HUMAN_VERIFICATION_GUIDANCE +
  " In the virtual desktop, immediately call ask_question with " +
  "desktopHelp: { message, doneLabel, skipLabel } in the user's language. " +
  "Keep message to one short sentence explaining the needed human action. " +
  "This shows an inline preview with Step In, Done and Skip. Wait for the response. " +
  "After Done, inspect a fresh snapshot. If verification remains, request help again. " +
  "Skip leaves the request unresolved. Use the same desktopHelp request for other steps that require direct user interaction.";
