import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { Glob } from "bun";

import { LEGACY_JOB_TYPES } from "../plugins/defaults/memory/jobs-worker.js";

/**
 * Names already stored on disk, in Qdrant, or in message metadata. Renaming
 * one strands the data saved under the old name.
 */
const FROZEN_NAMES = [
  "memory_graph_nodes",
  "memory_graph_edges",
  "memory_graph_triggers",
  "memory_graph_node_edits",
  "memory_segments",
  "memory_summaries",
  "memory_embeddings",
  "memory_checkpoints",
  "memory_jobs",
  "memory_recall_logs",
  "conversation_graph_memory_state",
  "activation_state",
  "memory_v2_activation_logs",
  "memory_v2_injection_events",
  "memory_v3_selections",
  "memory_v3_pools",
  "memory_v3_pool_inputs",
  "memory_v3_pool_texts",
  "memory_v3_injected_sections",
  "memory_v3_ever_injected",
  "memory_retrospective_state",
  "activation_sessions",
  "memory_v2_concept_pages",
  "memory_v3_sections",
  ".memory-v2-reembed-required",
  ".v2-state",
  "memory_v2_consolidation",
  "skill-authored-card",
  "memoryV2Consolidation",
  "memoryRetrospective",
  "memoryInjectedBlock",
  "memoryV2StaticBlock",
  "memoryV3InjectedBlock",
  "memoryV3InjectedBlockFormat",
  "memoryV3PointerBlock",
  "memoryV3SpotlightBlock",
  "memory-v2-static",
  "MEMORY_V2_DISABLED",
  "memory.v2.sweep",
  "memory_v2_consolidate_last_run",
  "memory_v3_maintain_last_run",
  "memory_v2_consolidate_failure_state",
  "memory_v3_maintain:sections_embedded_through_ms",
  "memory_v3_maintain:section_chunker_version",
  "memory_v3_maintain:section_rebuild_pending",
  "memory_v3_injected_sections:legacy_copy_done",
  "graph_maintenance:decay:last_run",
  "graph_maintenance:consolidate:last_run",
  "graph_maintenance:pattern_scan:last_run",
  "graph_maintenance:narrative:last_run",
  "pkb_filing_last_run",
  "pkb_compaction_last_run",
  "retro_sweep:last_run",
  "memory_tier",
  "memory_v3_injection_gate",
  "memory_v3_selection",
  "memory_retrospective_run",
];

/** Retired job types whose leftover rows must still be dropped quietly. */
const RETIRED_JOB_TYPES = [
  "embed_item",
  "extract_items",
  "batch_extract",
  "extract_entities",
  "cleanup_stale_superseded_items",
  "backfill_entity_relations",
  "refresh_weekly_summary",
  "refresh_monthly_summary",
  "journal_carry_forward",
  "generate_capability_cards",
  "generate_thread_starters",
  "memory_v2_rebuild_edges",
  "memory_v3_consolidate",
  "memory_v3_index_maintenance",
  "memory_v3_edge_learning",
  "memory_proc_distill",
  "conversation_analyze",
];

const SRC_DIR = join(import.meta.dir, "..");

/** Production code with comments removed, excluding migrations. */
function productionSource(): string {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const parts: string[] = [];
  for (const path of new Glob("**/*.ts").scanSync({ cwd: SRC_DIR })) {
    if (/__tests__\/|migrations\/|\.(?:test|d)\.ts$/.test(path)) {
      continue;
    }
    const source = readFileSync(join(SRC_DIR, path), "utf-8");
    if (FROZEN_NAMES.some((name) => source.includes(name))) {
      parts.push(transpiler.transformSync(source));
    }
  }
  return parts.join("\n");
}

function isPresent(name: string, source: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w:-])${escaped}(?![\\w:-])`).test(source);
}

describe("frozen memory names", () => {
  test("a renamed name is reported", () => {
    expect(isPresent("memory_jobs", 'table("memory_jobs_v2")')).toBe(false);
    expect(isPresent("memory_jobs", 'table("memory_jobs")')).toBe(true);
  });

  test("every persisted name is still used in production code", () => {
    const source = productionSource();
    const missing = FROZEN_NAMES.filter((name) => !isPresent(name, source));
    expect(missing, "Persisted names never change").toEqual([]);
  });

  test("retired job types stay in LEGACY_JOB_TYPES", () => {
    const missing = RETIRED_JOB_TYPES.filter(
      (type) => !LEGACY_JOB_TYPES.has(type),
    );
    expect(missing, "Leftover rows would fail as unknown types").toEqual([]);
  });
});
