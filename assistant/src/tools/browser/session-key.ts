/** The key a named browser session's page is stored under. */
export function browserCliConversationKey(sessionId: string): string {
  return `browser-cli:${sessionId}`;
}
