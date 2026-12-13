/**
 * Pure aggregation over judged rows.
 *
 * Unanswerable rows carry zeroed judge scores (see judge-report.ts) and are
 * excluded from the judge means — the same methodology as the internal
 * /quality page's `NULLIF(..., 0)` exclusion, so the numbers are comparable.
 */
import type { JudgedRow, PairedRow, SystemAggregate } from '$lib/types/compare';

function meanExcludingUnanswerable(
  rows: JudgedRow[],
  pick: (r: JudgedRow) => number
): number | null {
  const vals = rows.filter((r) => r.answerableFromContext).map(pick);
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

export function aggregateJudged(systemLabel: string, rows: JudgedRow[]): SystemAggregate {
  const failureTypeCounts: Record<string, number> = {};
  for (const r of rows) {
    const key = r.failureType ?? 'unclassified';
    failureTypeCounts[key] = (failureTypeCounts[key] ?? 0) + 1;
  }
  // `not_ingested` rows never reached the judge — the page was not in that
  // system's index, so the row says nothing about its RAG quality. Rating them
  // would distort both rates, and in opposite directions: they never
  // hallucinate, so they flatter hallucinationRate, and they are never
  // answerable, so they depress answerableRate. A system that crawled half the
  // site would otherwise look as truthful as one that crawled all of it.
  // Excluded here for the same reason judge means already exclude them; the
  // count stays visible in failureTypeCounts.
  const judged = rows.filter((r) => r.failureType !== 'not_ingested');
  const hallucinationCount = judged.filter((r) => r.hallucination).length;
  const answerableCount = judged.filter((r) => r.answerableFromContext).length;

  return {
    systemLabel,
    total: rows.length,
    judge: {
      groundedness: meanExcludingUnanswerable(rows, (r) => r.groundedness),
      completeness: meanExcludingUnanswerable(rows, (r) => r.completeness),
      correctness: meanExcludingUnanswerable(rows, (r) => r.correctness),
      judgeMean: meanExcludingUnanswerable(rows, (r) => r.judgeMean),
    },
    hallucinationRate: judged.length ? hallucinationCount / judged.length : 0,
    failureTypeCounts,
    answerableRate: judged.length ? answerableCount / judged.length : 0,
  };
}

/** Align both systems' rows on queryId for the per-question drill-down. */
export function pairRows(a: JudgedRow[], b: JudgedRow[]): PairedRow[] {
  const byId = new Map<string, PairedRow>();
  const upsert = (r: JudgedRow, side: 'a' | 'b') => {
    const existing = byId.get(r.queryId);
    if (existing) {
      existing[side] = r;
      if (!existing.query) existing.query = r.query;
      return;
    }
    byId.set(r.queryId, {
      queryId: r.queryId,
      query: r.query,
      a: side === 'a' ? r : null,
      b: side === 'b' ? r : null,
    });
  };
  for (const r of a) upsert(r, 'a');
  for (const r of b) upsert(r, 'b');
  return [...byId.values()];
}

/** Queries one system answered and the other did not — an unfair-comparison signal. */
export function coverageMismatch(
  a: JudgedRow[],
  b: JudgedRow[]
): { onlyInA: string[]; onlyInB: string[] } {
  const idsA = new Set(a.map((r) => r.queryId));
  const idsB = new Set(b.map((r) => r.queryId));
  return {
    onlyInA: [...idsA].filter((id) => !idsB.has(id)),
    onlyInB: [...idsB].filter((id) => !idsA.has(id)),
  };
}
