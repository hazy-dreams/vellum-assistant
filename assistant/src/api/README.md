# @vellumai/assistant-api

Public API surface for consumers of the assistant runtime — web client, gateway,
evals, future external clients. This directory is the **source of truth** for
the wire contracts the assistant exposes: schemas, types, and pure helpers.

Internal assistant code imports the files in this directory via relative paths
(e.g. `../../api/events/open-url.js`). External consumers import it as the
workspace package `@vellumai/assistant-api`, a `workspace:*` symlink to this
directory, so an edit here reaches them immediately. The generated HTTP
client is separate: it comes from `assistant/openapi.yaml`, regenerated with
`cd assistant && bun run generate:openapi` and consumed by
`cd clients/web && bun run openapi-ts`.

## Architecture

`AssistantEvent` (re-exported alongside the schema) is `z.infer<typeof
AssistantEventSchema>`. Consumers reference this single type rather than
re-listing the individual member types: as new events migrate in, they appear
in `AssistantEvent` automatically.

## Migration recipe

### 1. Add the canonical schema

One file per event under `./events/`. Schemas use Zod's default strip
mode — unknown fields are silently discarded during parsing so the
server can add transport-level metadata (e.g. `seq`) without breaking
client validation.

Add the type/schema re-export pair to `./index.ts`, alphabetically, and append
the schema to the `AssistantEventSchema` discriminated union. No other changes
to the canonical package are needed — `AssistantEvent` picks the new member
up automatically.

### 2. Adopt the canonical type in daemon code

In `assistant/src/daemon/message-types/<domain>.ts`, delete the local
`interface MyEvent { … }` declaration and import the canonical `MyEvent`
type from `../../api/events/my-event.js`. The domain-level
`_<Domain>ServerMessages` union alias (consumed by `message-protocol.ts`)
keeps its existing shape — it just references the canonical types now.

**Do not add `export type MyEventLocalName = MyEvent` alias bridges in the
daemon message-types files.** They shadow the canonical name and create a
second name for the same thing — exactly the drift this directory exists to
prevent. Reference the canonical `*Event` name directly inside the
`_<Domain>ServerMessages` aggregator union, and have downstream daemon
consumers import the canonical type from `../../api/events/<name>.js` at the
use site. The only thing that should live in `message-types/<domain>.ts` for
a migrated event is the import and the union membership.

### 3. Tests

Add parser tests for each migrated event covering:

- happy path with all fields
- minimal required only
- missing required field → `UnknownEvent`
- unknown extra field is silently stripped, event still parses

For happy-path tests, inline the discriminator literal in both the input and
the expected object. `const data = { type: "my_event", … }` widens
`data.type` to `string`, breaking the discriminated-union match when the
result is compared with `toEqual(data)`.

Handler-level tests in the consuming domain modules typically need no change
— the canonical types are wire-compatible with the previous local interfaces.

### 4. Local greenlight gate

Run before push, in order:

```bash
# Regenerate the OpenAPI spec and the web client from it
( cd assistant && bun run generate:openapi )
( cd clients/web && bun run openapi-ts )

# Type-check both packages
( cd assistant && bunx tsc --noEmit )
( cd clients/web && bunx tsc --noEmit )

# Lint + format the touched files
bunx eslint <files>
bunx prettier --write <files>
```

`format:check` is a distinct CI gate from `lint`; format the touched files
before push.
