# OAuth: Agent Instructions

## Adding a provider (`seed-providers.ts`)

- `injectionTemplates` is a security boundary: its `hostPattern` values are the full set of hosts the credential may be sent to. Name documented hosts exactly, and use `*.` only for per-tenant hosts that cannot be enumerated. Redirect targets never receive the credential, so do not list them.
- Set `responseOkField` on every row, bot rows included, whose API reports failure in the body of a 2xx.
- Open the `logoUrl` before committing it; the test checks only the prefix. Simple Icons drops brands on trademark request, so use the `glincker/thesvg` source for those. Prefer bundling the logo in the web client.
- Managed connections use Vellum's OAuth app, not `defaultScopes`. Anything naming scopes for one must use scopes approved for that app: managed Google grants Gmail only as `https://mail.google.com/`.

## Passthrough proxy

- Never log the grant or the credential, and never let the raw token leave the connection: call `connection.request()` only.
- A WebSocket upgrade, or any route answered before the route table, bypasses both edge auth and `enforcePolicy`. It must carry its own identity check.
- The daemon's IPC server runs no policy check, so the gateway's IPC proxy is the only enforcement for a request served that way.
- Only bring-your-own connections are byte-exact. Managed ones re-serialize JSON, rebuild the query string, follow redirects, and limit headers, so a provider that signs its query cannot work over managed.
