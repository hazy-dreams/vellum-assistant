---
name: add-mcp-integration
description: >
  Add a vendor's remote MCP server to the bundled integrations catalog
  (plugins/mcp-catalog/<name>/ and plugins/marketplace.json). Use when asked to
  "add <vendor> MCP", "add <vendor> to integrations", or to check whether a
  vendor's MCP server is an easy addition.
---

# Add an MCP Integration

One provider per PR. Copy the file shapes from an existing entry such as `plugins/mcp-catalog/linear/`.

## Vet the server first

- Remote servers only. Reject one that needs `npx`, `uvx` or Docker.
- It must support OAuth discovery and dynamic client registration, because a plugin cannot ship a client secret. POST an `initialize` request, follow `resource_metadata` from the `401`, and read the issuer's metadata.
- Required: `registration_endpoint`, `code` in `response_types_supported`, and `S256` if `code_challenge_methods_supported` is present. Without `refresh_token` support users must sign in again and again.
- Prove registration by registering a throwaway client shaped like `buildMcpOAuthClientMetadata` (`packages/service-contracts/src/mcp-oauth.ts`). Do not judge `token_endpoint_auth_methods_supported` from the metadata.
- If an `example.com` redirect is rejected, retry with a real assistant callback before rejecting the vendor. Success with `example.com` does not prove the real callback is allowed.
- Setup mode is `oauth` when registration works, and `manual` when the vendor must allowlist the redirect first (see `ramp`).
- No registration endpoint, or only confidential clients: stop and report that it is not a catalog addition.

## Add it

- Set `integration.oauthProvider` if the vendor is already in `assistant/src/oauth/seed-providers.ts`, so the page groups both connections.
- Icon: the vendor's official asset first, then Simple Icons pinned to a commit. Put it on an opaque white background so it reads on the dark theme, and look at the result. Credit the source in `ICON_ATTRIBUTION.md`.
- `description` and `homepage` match between `plugin.json` and `marketplace.json`, `homepage` is the MCP docs URL, the icon is 128x128, and `ICON_ATTRIBUTION.md` exists.
- Generate in this order: `scripts/plugins/sync-local-plugin-icons.mjs`, `scripts/plugins/generate-plugin-icons.mjs`, `meta/sync-bundled-copies.ts`, `assistant/scripts/generate-bundled-plugin-packages.ts`. Only `<name>` should change.
- Update `mcp-marketplace-inventory.test.ts`, then run the commands in `.github/workflows/pr-marketplace.yaml` by hand.

## Before shipping

Connect on a real assistant with a vendor account and confirm a tool call returns real data. If nobody can, add `<name>` to `MCP_CATALOG_QA_INTEGRATION_NAMES` so it stays hidden, and say in the PR that it is untested.
