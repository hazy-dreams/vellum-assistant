# Memory plugin

Overview: `assistant/docs/architecture/memory.md`. Tier predicates: `assistant/src/config/memory-v3-gate.ts`.

## Rules

- Assistants move v1 → v2 → v3 and never back. Do not build anything for a return to a lower tier (reconciling its state, keeping its data warm, postponing its jobs). A gap that only shows after a downgrade is not a bug.
- `v1/` and `v2/` are being retired: add nothing to them. Shared concept-page code goes in `substrate/`, live-engine code in `v3/`, tier-agnostic capture at the plugin root.
- A `v2` in a name does not make it part of the v2 engine. Many such names belong to the substrate and outlive v2 (`memory_v2_consolidate`, `memory-v2-static`, `context-search/sources/memory-v2.ts`). `graph/` is not v1 either: every tier writes to it.
- A persisted or wire-visible name never changes once shipped. Add each new one to `FROZEN_NAMES` in `frozen-memory-names.test.ts`.
- When a job type is retired, add it to `LEGACY_JOB_TYPES` in `jobs-worker.ts`, or leftover rows fail as unknown types.
- Write `memory/buffer.md` only through `buffer-file.ts`. Rewriting it from an earlier read loses facts saved in between.
- Do not add a second parser for wikilinks and `links:` (`substrate/page-links.ts`), buffer entries (`buffer-format.ts`) or injected blocks (`substrate/injected-block-slugs.ts`).
- Gate v1 work on `isMemoryV1Active`, not `!usesConceptPageMemory`, which is also true when memory is off.

## Deleting v1 or v2

Delete the directory, then follow the type errors, the tier guard's stale exemptions, and `grep -rn 'delete with v1'` (or `v2`). These are the traps that will not show up that way:

- v1 is blocked until two all-tier pieces have a new home: the graph node store (`graph/store.ts`, `capability-seed.ts`, `tool-handlers.ts`) and the compaction resets in `graph/conversation-graph-memory.ts`.
- Move `migrateToolCreatedItems` out of `v1/graph/bootstrap.ts`, never delete it. Keep its exported name and its position in `persistence/steps.ts`. Without it, an upgrade strands legacy memories in the old table.
- The v1 calls in `global-search-routes.ts` and `tools/filesystem/write.ts` already do nothing on v2 and v3. Delete them, do not port them.
- Before removing the `memory.v2` fallback in `substrate/tuning.ts`, ship a migration that copies every resolved value into `memory.substrate`, even values equal to a default. Migration 135 skipped those, so dropping the fallback silently changes retrieval.
- `src/memory-v2-routes.ts` also serves the substrate. Keep `concept-page`, `list-concept-pages`, `reembed-skills`, `validate`, and the `reembed` operation of `backfill`, the only on-demand full re-embed.
