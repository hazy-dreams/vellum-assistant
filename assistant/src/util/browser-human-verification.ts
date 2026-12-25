export const DESKTOP_HELP_GUIDANCE =
  "Stop and hand the browser to the user when a site requires human verification. " +
  "In the virtual desktop, immediately call ask_question with " +
  "desktopHelp: { message, doneLabel, skipLabel } in the user's language. " +
  "Keep message to one short sentence explaining the needed human action. " +
  "This shows an inline preview with Step In, Done and Skip. Wait for the response. " +
  "After Done, inspect a fresh snapshot. If verification remains, request help again. " +
  "Skip leaves the request unresolved. Use the same desktopHelp request for other steps that require direct user interaction.";
