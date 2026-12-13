import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type {
  ComparisonPayload,
  CoverageManifest,
  EvalReport,
  LatencyAggregate,
  RetrievalAggregate,
} from '$lib/types/compare';
import { judgeReport } from '$lib/server/compare/judge-report';
import { aggregateJudged, pairRows, coverageMismatch } from '$lib/server/compare/aggregate';
import { saveComparison } from '$lib/server/compare/store';
import { readReportsBody } from '$lib/server/compare/request-body';
import { createDbStore } from '$lib/server/evaluation/judge-cache';
import { diffCoverage } from '$lib/server/compare/coverage';

function validateReport(x: unknown, which: string): string | null {
  const r = x as EvalReport;
  if (!r || typeof r !== 'object') return `${which}: not a JSON object`;
  if (typeof r.systemLabel !== 'string') return `${which}: missing systemLabel`;
  if (typeof r.questionSetVersion !== 'string') return `${which}: missing questionSetVersion`;
  if (!Array.isArray(r.rows)) return `${which}: missing rows[]`;
  for (const [i, row] of r.rows.entries()) {
    if (typeof row?.queryId !== 'string') return `${which}: row ${i} missing queryId`;
    if (typeof row?.answer !== 'string') return `${which}: row ${i} missing answer`;
    if (typeof row?.context !== 'string') return `${which}: row ${i} missing context`;
    if (typeof row?.retrieval?.recallAt10 !== 'number')
      return `${which}: row ${i} missing retrieval metrics`;
  }
  return null;
}

function validateCoverage(x: unknown, which: string): string | null {
  if (x === undefined || x === null) return null;
  const c = x as CoverageManifest;
  if (typeof c !== 'object') return `${which}: not a JSON object`;
  if (!Array.isArray(c.ingestedUrls)) return `${which}: missing ingestedUrls[]`;
  if (c.ingestedUrls.some((u) => typeof u !== 'string'))
    return `${which}: ingestedUrls must all be strings`;
  return null;
}

const RETRIEVAL_KEYS: (keyof RetrievalAggregate)[] = [
  'recallAt5',
  'recallAt10',
  'mrr',
  'ndcg',
  'hitAt1',
  'hitAt5',
  'hitAt10',
];

/**
 * Recompute retrieval aggregates from the rows rather than trusting the
 * report's own `summary` block — the reports come from another machine.
 */
function retrievalAggregate(report: EvalReport): RetrievalAggregate {
  const out = {} as RetrievalAggregate;
  const n = report.rows.length;
  for (const k of RETRIEVAL_KEYS) {
    out[k] = n ? report.rows.reduce((s, r) => s + (r.retrieval[k] ?? 0), 0) / n : 0;
  }
  return out;
}

function latencyAggregate(report: EvalReport): LatencyAggregate {
  const rows = report.rows;
  const mean = (pick: (r: (typeof rows)[number]) => number) =>
    rows.length ? rows.reduce((s, r) => s + pick(r), 0) / rows.length : 0;
  const totals = rows.map((r) => r.latency?.totalMs ?? 0).sort((a, b) => a - b);
  const p95 = totals.length ? totals[Math.min(Math.ceil(0.95 * totals.length) - 1, totals.length - 1)] : 0;
  return {
    retrievalMs: mean((r) => r.latency?.retrievalMs ?? 0),
    generationMs: mean((r) => r.latency?.generationMs ?? 0),
    totalMs: mean((r) => r.latency?.totalMs ?? 0),
    totalP95Ms: p95,
  };
}

export const POST: RequestHandler = async ({ request }) => {
  const read = await readReportsBody(request);
  if (!read.ok) return json({ error: read.message }, { status: read.status });
  const body = read.value as {
    reportA?: unknown;
    reportB?: unknown;
    coverageA?: CoverageManifest | null;
    coverageB?: CoverageManifest | null;
  };

  const problem =
    validateReport(body.reportA, 'reportA') ??
    validateReport(body.reportB, 'reportB') ??
    validateCoverage(body.coverageA, 'coverageA') ??
    validateCoverage(body.coverageB, 'coverageB');
  if (problem) return json({ error: problem }, { status: 400 });

  const reportA = body.reportA as EvalReport;
  const reportB = body.reportB as EvalReport;

  if (!reportA.rows.length && !reportB.rows.length) {
    return json({ error: 'Both reports are empty — nothing to compare' }, { status: 400 });
  }

  // Sequential, not parallel: a single local Ollama serialises anyway, and
  // running both at once only risks judge timeouts. Both share one cache store
  // so a row judged in one pairwise view is reused in the other five.
  const store = createDbStore();
  const coverageA = body.coverageA ?? null;
  const coverageB = body.coverageB ?? null;

  const judgedA = await judgeReport(reportA, { store, coverage: coverageA });
  const judgedB = await judgeReport(reportB, { store, coverage: coverageB });

  const groundTruthUrls = [
    ...new Set([...reportA.rows, ...reportB.rows].flatMap((r) => r.expectedUrls ?? [])),
  ];
  const coverage = diffCoverage(coverageA, coverageB, groundTruthUrls);

  const payload: ComparisonPayload = {
    reportA: {
      systemLabel: reportA.systemLabel,
      questionSetVersion: reportA.questionSetVersion,
      sessionId: reportA.sessionId,
    },
    reportB: {
      systemLabel: reportB.systemLabel,
      questionSetVersion: reportB.questionSetVersion,
      sessionId: reportB.sessionId,
    },
    versionMismatch: reportA.questionSetVersion !== reportB.questionSetVersion,
    coverageMismatch: coverageMismatch(judgedA, judgedB),
    retrieval: { a: retrievalAggregate(reportA), b: retrievalAggregate(reportB) },
    aggregates: {
      a: aggregateJudged(reportA.systemLabel, judgedA),
      b: aggregateJudged(reportB.systemLabel, judgedB),
    },
    judgedRows: { a: judgedA, b: judgedB },
    pairedRows: pairRows(judgedA, judgedB),
    latency: { a: latencyAggregate(reportA), b: latencyAggregate(reportB) },
    coverage,
  };

  const id = await saveComparison(payload);
  return json({ id, ...payload });
};
