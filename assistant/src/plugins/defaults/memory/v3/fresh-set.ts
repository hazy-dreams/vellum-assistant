/**
 * Recency fresh-set lane.
 *
 * Returns the page slugs whose effective recency (`PageIndexEntry.freshAt`:
 * the parsed `origin_date` frontmatter when present, else the file mtime)
 * falls inside the recency window, newest first, capped at K. Origin-dated
 * imports sort by their original chronology instead of their import time.
 * The fresh set keeps *just-written* pages in the candidate pool: a page
 * consolidated minutes ago has no selection history and a
 * "what happened today?"-shaped message gives the finder lanes nothing
 * lexical to match it on. Recency is exactly the signal those lanes are
 * missing, so it gets its own lane, bounded by time rather than by count so a
 * large corpus can't stretch "recent" back weeks.
 *
 * Like core and hot, the fresh set is a stable-prefix lane: it is computed at
 * lane init and recomputed only on lane invalidation (the consolidation
 * cadence), so its membership — and therefore the selector's cache-stable
 * prefix — never changes mid-window. A page can therefore outlive the window
 * by at most one consolidation interval.
 *
 * Slugs in `excludeSlugs` (core + hot members) are dropped before the K cut —
 * those pages already sit in the stable prefix, so re-listing them would only
 * spend fresh slots on duplicates. Synthetic capability entries carry
 * `freshAt: null` and are skipped: they have no on-disk write to be fresh by.
 */
import type { Slug } from "./types.js";

/** The slice of a page-index entry the fresh lane ranks on. */
export interface FreshSetEntry {
  slug: Slug;
  /** Effective recency in epoch ms (origin date when declared, else file
   *  mtime); pre-epoch origin dates are valid zero or negative values.
   *  `null` for synthetic entries (skills, CLI commands). */
  freshAt: number | null;
}

export interface FreshSetOptions {
  /** Maximum number of slugs returned; `0` disables the lane. */
  k: number;
  /** Oldest effective recency (epoch ms) still inside the recency window. */
  since: number;
  /** Slugs excluded from the result (core + hot — fresh never duplicates the
   *  rest of the stable prefix). */
  excludeSlugs: Set<string>;
}

/**
 * Compute the fresh slugs (`freshAt >= since`) by effective recency, newest
 * first, capped at `k`.
 *
 * Deterministic for fixed inputs: ties break `freshAt` desc, then slug asc.
 */
export function computeFreshSet(
  entries: readonly FreshSetEntry[],
  opts: FreshSetOptions,
): Slug[] {
  const { k, since, excludeSlugs } = opts;
  if (k <= 0) {
    return [];
  }

  return entries
    .filter(
      (entry): entry is FreshSetEntry & { freshAt: number } =>
        entry.freshAt !== null &&
        Number.isFinite(entry.freshAt) &&
        entry.freshAt >= since &&
        !excludeSlugs.has(entry.slug),
    )
    .sort((a, b) => b.freshAt - a.freshAt || (a.slug < b.slug ? -1 : 1))
    .slice(0, k)
    .map((entry) => entry.slug);
}
