# Security

- When an integration's API keys have a recognizable prefix, add it to `PREFIX_PATTERNS` in `packages/service-contracts/src/secret-detection.ts`. Blocking, scanning and log redaction all read that list.
- Wrap any text the assistant didn't write in `wrapUntrustedContent()` before it reaches the model. That includes tool results such as pages, search results, inboxes and browser titles or labels.
- Keep the tool's own words (errors, instructions, next steps) outside the fence, including in code that later rewrites the result.
- If a tool already caps its output, pass a larger `maxChars` so the fence doesn't silently cut it.
- Cap every outside string that appears before the important part, such as a URL or title. Otherwise it can use up the budget and push the rest out.
- Run URLs through `sanitizeUrlStringForOutput()` before showing them, because they can contain credentials.
