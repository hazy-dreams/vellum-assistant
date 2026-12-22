import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { WorkspaceMigration } from "./types.js";

/**
 * Strip a persisted `llm.callSites.compactionAgent` entry.
 *
 * The chat's own model writes its compaction summaries, so there is no profile
 * to pick for them and `compactionAgent` is not a valid call site. The config
 * loader ignores the key, but `GET /config` serves the raw file, so a leftover
 * entry would still count as an override in the settings page.
 */
export const removeCompactionAgentCallsiteMigration: WorkspaceMigration = {
  id: "164-remove-compaction-agent-callsite",
  description: "Remove the compactionAgent entry from llm.callSites",
  run(workspaceDir: string): void {
    const configPath = join(workspaceDir, "config.json");
    if (!existsSync(configPath)) {
      return;
    }

    let config: Record<string, unknown>;
    try {
      const raw = JSON.parse(readFileSync(configPath, "utf-8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return;
      }
      config = raw as Record<string, unknown>;
    } catch {
      return;
    }

    const llm = config.llm;
    if (!llm || typeof llm !== "object" || Array.isArray(llm)) {
      return;
    }

    const callSites = (llm as Record<string, unknown>).callSites;
    if (
      !callSites ||
      typeof callSites !== "object" ||
      Array.isArray(callSites)
    ) {
      return;
    }

    const sites = callSites as Record<string, unknown>;
    if (!("compactionAgent" in sites)) {
      return;
    }

    delete sites.compactionAgent;

    // Prune the now-empty callSites map; an absent key is equivalent to the
    // schema's `{}` default.
    if (Object.keys(sites).length === 0) {
      delete (llm as Record<string, unknown>).callSites;
    }

    writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
  },
  down(_workspaceDir: string): void {
    // Forward-only: the call site does not exist.
  },
};
