/**
 * Runs the internal LLM-as-judge over an uploaded report.
 *
 * Both reports are judged by the same model on the same machine in the same
 * pass, which is the whole point of moving judging out of the collector: the
 * two systems are then scored under identical conditions.
 *
 * Verdicts are cached on content, because the comparison flow judges each
 * system against three others and the judge is non-deterministic — without the
 * cache the same system would score differently in different views.
 *
 * Rows whose ground-truth pages were never ingested are labelled `not_ingested`
 * and skip the judge entirely: judging an answer against a context that could
 * never have contained the answer measures the crawler, not the RAG.
 */
import { judgeAnswer, classifyFailureType, JUDGE_PROCEDURE } from '$lib/server/evaluation/judge';
import { DEFAULT_JUDGE_MODEL } from '$lib/server/llm/client';
import { withJudgeCache, type JudgeCacheStore } from '$lib/server/evaluation/judge-cache';
import { isNotIngested } from '$lib/server/compare/coverage';
import type { CoverageManifest, EvalReport, JudgedRow } from '$lib/types/compare';

export interface JudgeReportOptions {
  store?: JudgeCacheStore;
  coverage?: CoverageManifest | null;
  onProgress?: (done: number, total: number) => void;
}

function unjudgedRow(
  row: EvalReport['rows'][number],
  failureType: JudgedRow['failureType']
): JudgedRow {
  return {
    queryId: row.queryId,
    query: row.query,
    groundedness: 0,
    completeness: 0,
    correctness: 0,
    hallucination: false,
    answerableFromContext: false,
    judgeMean: 0,
    failureType,
    recallAt10: row.retrieval.recallAt10,
    totalMs: row.latency.totalMs,
  };
}

/** Judge every row of a report. Returns judged rows aligned to report.rows. */
export async function judgeReport(
  report: EvalReport,
  options: JudgeReportOptions = {}
): Promise<JudgedRow[]> {
  const { store, coverage = null, onProgress } = options;
  const out: JudgedRow[] = [];

  for (const row of report.rows) {
    if (isNotIngested(row.expectedUrls ?? [], coverage)) {
      out.push(unjudgedRow(row, 'not_ingested'));
      onProgress?.(out.length, report.rows.length);
      continue;
    }

    // No explicit `runs` here — judgeAnswer's own default (DEFAULT_JUDGE_RUNS)
    // is the single source of truth that also feeds JUDGE_PROCEDURE. Hardcoding
    // a literal here would silently desync from that fingerprint if the default
    // ever changed.
    const call = () => judgeAnswer({ question: row.query, context: row.context, answer: row.answer });

    const scores = store
      ? await withJudgeCache(
          store,
          {
            judgeModel: DEFAULT_JUDGE_MODEL,
            procedure: JUDGE_PROCEDURE,
            queryId: row.queryId,
            question: row.query,
            answer: row.answer,
            context: row.context,
          },
          call
        )
      : await call();

    if (!scores) {
      // Judge produced nothing usable. Record the row as unjudged rather than
      // dropping it, so the two systems' row counts still line up.
      out.push(unjudgedRow(row, null));
      onProgress?.(out.length, report.rows.length);
      continue;
    }

    const answerable = scores.answerableFromContext ?? true;
    const rawMean = (scores.groundedness + scores.completeness + scores.answerQuality) / 3;

    // Zero out unanswerable rows to match the internal quality methodology —
    // aggregateJudged() then excludes them from the means.
    const failureType = classifyFailureType(
      row.retrieval.recallAt10,
      rawMean,
      scores.hallucination,
      scores.answerableFromContext,
      false
    );

    out.push({
      queryId: row.queryId,
      query: row.query,
      groundedness: answerable ? scores.groundedness : 0,
      completeness: answerable ? scores.completeness : 0,
      correctness: answerable ? scores.answerQuality : 0,
      hallucination: scores.hallucination,
      answerableFromContext: answerable,
      judgeMean: answerable ? rawMean : 0,
      failureType,
      recallAt10: row.retrieval.recallAt10,
      totalMs: row.latency.totalMs,
    });
    onProgress?.(out.length, report.rows.length);
  }

  return out;
}
