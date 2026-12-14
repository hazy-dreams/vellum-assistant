// ---------------------------------------------------------------------------
// Memory substrate — daemon-startup helpers
// ---------------------------------------------------------------------------
//
// Shared by the v2 injection engine and memory-v3; active whenever
// `usesConceptPageMemory()` holds.
//
// Small focused module that holds the gating + dispatch logic for v2-specific
// startup work invoked from `lifecycle.ts` (and, for the post-credential
// capability reseed, from the secrets route). Lives in its own file so the unit
// test for the gate does not have to mount the entire lifecycle import graph.

import { usesConceptPageMemory } from "../../../../config/memory-v3-gate.js";
import type { AssistantConfig } from "../../../../config/schema.js";
import { getLogger } from "../logging.js";
import { getWorkspaceDir } from "../paths.js";

const log = getLogger("boot-maintenance");

/**
 * Fire-and-forget seed of the v2 skill entries (now indexed alongside concept
 * pages in `memory_v2_concept_pages` under the `skills/<id>` slug prefix), and
 * a one-shot best-effort cleanup of the legacy `memory_v2_skills` Qdrant
 * collection. Uses a dynamic import so v2 code does not load unless the gate
 * passes. Never awaits — startup must not block on this (see
 * `assistant/CLAUDE.md` daemon startup philosophy).
 */
export function maybeSeedCapabilitySkills(config: AssistantConfig): void {
  if (!usesConceptPageMemory(config.memory)) {
    return;
  }
  void import("./skill-store.js")
    .then(({ seedV2SkillEntries }) => seedV2SkillEntries())
    .catch((err) => log.warn({ err }, "Failed to seed v2 skill entries"));
  void import("./qdrant.js")
    .then(({ dropLegacySkillsCollection }) => dropLegacySkillsCollection())
    .catch((err) =>
      log.warn(
        { err },
        "Failed to drop legacy memory_v2_skills collection — non-fatal",
      ),
    );
}

/**
 * Fire-and-forget seed of the v2 CLI-subcommand entries (indexed alongside
 * concept pages and skills in `memory_v2_concept_pages` under the
 * `cli-commands/<name>` slug prefix). Dynamic import keeps v2 code out of the
 * startup graph when the gate is off. Never awaits — startup must not block.
 */
export function maybeSeedCliCommandCards(config: AssistantConfig): void {
  if (!usesConceptPageMemory(config.memory)) {
    return;
  }
  void import("./cli-command-store.js")
    .then(({ seedV2CliCommandEntries }) => seedV2CliCommandEntries())
    .catch((err) => log.warn({ err }, "Failed to seed v2 CLI-command entries"));
}

/**
 * Build the v2 BM25 corpus stats (per-token document frequencies + avg doc
 * length), then re-seed the v2 skill entries so any skills written during
 * cold start with the legacy TF encoder get rewritten with stemmed BM25
 * vectors. The cold-start window exists because the very first
 * `maybeSeedCapabilitySkills` call can race ahead of the corpus-stats build —
 * `skill-store.runSeedOnce` falls back to `generateSparseEmbedding` while
 * `getConceptPageCorpusStats()` is still `null`, leaving stored skill
 * sparse vectors in a different hash space than the BM25 query vectors
 * callers issue (see `simBatch`, `activation.selectCandidates`). Reseeding
 * here closes that gap without operator intervention.
 *
 * Fire-and-forget by design — startup must not block on either step. The
 * reseed depends on the corpus-stats build, so a corpus-stats failure
 * short-circuits and skips the reseed (the BM25 vectors it would produce
 * would be wrong without fresh stats). Both steps log and swallow their own
 * errors so neither blocks startup.
 */
export async function rebuildBm25CorpusStatsAndReseedSkills(
  config: AssistantConfig,
): Promise<void> {
  if (!usesConceptPageMemory(config.memory)) {
    return;
  }

  try {
    const { rebuildConceptPageCorpusStats } = await import("./sparse-bm25.js");
    await rebuildConceptPageCorpusStats(getWorkspaceDir());
    log.info("Memory v2 BM25 corpus stats built");
  } catch (err) {
    log.warn(
      { err },
      "BM25 corpus-stats rebuild failed — sparse channel will fall back to TF-only until next rebuild",
    );
    return;
  }

  // Skills and CLI commands share the unified collection but are independent
  // catalogs — reseed in parallel so the second one isn't gated on the first.
  await Promise.all([
    (async () => {
      try {
        const { seedV2SkillEntries } = await import("./skill-store.js");
        await seedV2SkillEntries({ throwOnError: true });
        log.info(
          "Memory v2 skill embeddings re-seeded with BM25 vectors after corpus-stats build",
        );
      } catch (err) {
        log.warn(
          { err },
          "Failed to re-seed v2 skill entries after BM25 corpus-stats build — skills seeded during cold start may keep TF-only sparse vectors until next reseed",
        );
      }
    })(),
    (async () => {
      try {
        const { seedV2CliCommandEntries } =
          await import("./cli-command-store.js");
        await seedV2CliCommandEntries({ throwOnError: true });
        log.info(
          "Memory v2 CLI-command embeddings re-seeded with BM25 vectors after corpus-stats build",
        );
      } catch (err) {
        log.warn(
          { err },
          "Failed to re-seed v2 CLI-command entries after BM25 corpus-stats build — entries seeded during cold start may keep TF-only sparse vectors until next reseed",
        );
      }
    })(),
  ]);
}

/**
 * Reconcile the v2 concept-page Qdrant collection with the expected schema
 * and enqueue `memory_v2_reembed` when the collection is missing data.
 * Triggers reembed in two cases:
 *  - Drift: `ensureConceptPageCollection` returned `{ migrated: true }`
 *    after destructively recreating the collection (e.g. pre-#29823
 *    schemas lacking `summary_*` named vectors).
 *  - Empty-after-create: the collection has zero points but pages exist on
 *    disk — covers crash-mid-rebuild and external Qdrant wipes.
 *
 * Awaited inline by `lifecycle.ts` so the enqueue happens before the memory
 * worker drains its first batch; the body is wrapped in try/catch so a v2
 * failure never blocks startup.
 */
export async function maybeRebuildConceptCollection(
  config: AssistantConfig,
): Promise<void> {
  if (!usesConceptPageMemory(config.memory)) {
    return;
  }

  try {
    const {
      ensureConceptPageCollection,
      countConceptPagePoints,
      clearReembedSentinel,
    } = await import("./qdrant.js");
    const { hasConceptPages } = await import("./page-store.js");
    const { enqueueMemoryJob, hasActiveJobOfType } =
      await import("../../../../persistence/jobs-store.js");

    const { migrated } = await ensureConceptPageCollection();

    let shouldReembed = migrated;
    if (!shouldReembed) {
      const points = await countConceptPagePoints();
      if (points === 0 && (await hasConceptPages(getWorkspaceDir()))) {
        shouldReembed = true;
      }
    }

    if (shouldReembed) {
      // The lifecycle startup path runs `reconcileEmbeddingIdentity` immediately
      // before this, and on a commit-fresh/migrate action that reconcile already
      // enqueues `memory_v2_reembed`. Dedup against the in-flight job so the
      // reconcile-then-rebuild interleaving re-embeds the corpus once, not twice.
      if (hasActiveJobOfType("memory_v2_reembed")) {
        log.info(
          "Memory v2 reembed already queued — skipping duplicate enqueue",
        );
        await clearReembedSentinel();
        return;
      }
      const jobId = enqueueMemoryJob("memory_v2_reembed", {});
      log.info(
        { jobId, collectionMigrated: migrated },
        "Memory v2 collection rebuild required — enqueued reembed job",
      );
      // Clear the on-disk sentinel that the qdrant ensure-path writes before
      // delete: now that reembed is queued, the cross-call signal can retire.
      // If the sentinel never existed this is a no-op.
      await clearReembedSentinel();
    }
  } catch (err) {
    log.warn(
      { err },
      "Memory v2 collection schema check failed — continuing startup; v2 retrieval may be degraded",
    );
  }
}
