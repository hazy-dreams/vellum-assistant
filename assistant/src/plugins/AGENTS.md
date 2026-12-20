# Plugins

To author or scaffold a plugin, follow the `plugin-builder` skill. Before touching `defaults/memory/`, read its `AGENTS.md`.

## Plugin Self-Containment

- A plugin keeps all durable state in its own storage directory: schema applied idempotently in `init`, handles closed in `shutdown`, per-conversation rows purged in `conversation-deleted`. `defaults/image-fallback` is the example.
- A default plugin that opens its own database must have all three hooks.
- If storage cannot be opened, degrade. Never block boot or the turn.
- Do not grow `defaults/memory`'s main-database surface.

## Routes

Anything the gateway must tell a plugin goes under the plugin's `notices/` prefix, never under a path an actor client can reach.
