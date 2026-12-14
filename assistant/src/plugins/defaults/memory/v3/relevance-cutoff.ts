/**
 * Per-turn relevance cutoffs for the needle and dense finder lanes, measured
 * against the turn's best hit rather than a fixed score.
 *
 * Raw BM25F has no fixed scale and grows with query length, and the dense
 * embedder packs related and unrelated sections into a narrow cosine band, so
 * one absolute floor cannot separate relevant from incidental hits across
 * turns. A hit relative to the turn's best one can.
 */

export interface RelevanceCutoff {
  /** Needle hits scoring below this fraction of the turn's best needle score
   *  are dropped (canonical value: `memory.v3.relevanceCutoff.needleFractionOfTop`). */
  needleFractionOfTop: number;
  /** Dense hits more than this cosine below the turn's best dense hit are
   *  dropped (canonical value: `memory.v3.relevanceCutoff.denseMarginFromTop`). */
  denseMarginFromTop: number;
}

function topScore(hits: ReadonlyArray<{ score: number }>): number {
  return hits.reduce((best, hit) => Math.max(best, hit.score), -Infinity);
}

/** The hits scoring at least `fraction` of the best hit's score, order kept. */
export function withinFractionOfTop<T extends { score: number }>(
  hits: T[],
  fraction: number,
): T[] {
  const floor = topScore(hits) * fraction;
  return hits.filter((hit) => hit.score >= floor);
}

/** The hits scoring within `margin` of the best hit's score, order kept. */
export function withinMarginOfTop<T extends { score: number }>(
  hits: T[],
  margin: number,
): T[] {
  const floor = topScore(hits) - margin;
  return hits.filter((hit) => hit.score >= floor);
}
