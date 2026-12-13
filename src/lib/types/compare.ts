/**
 * Shared types for the partner comparison flow.
 *
 * Deliberately in `$lib/types` rather than `$lib/server` so the `/compare` page
 * can import them — SvelteKit rejects client imports from `$lib/server`.
 */
import type { CollectorRow, ReportSummary } from '$lib/server/collector/scoring';

/** The `report.json` a collector container exports. */
export interface EvalReport {
  systemLabel: string;
  sessionId: string;
  questionSetVersion: string;
  generatedAt: string;
  rows: CollectorRow[];
  summary: ReportSummary;
}

export interface JudgedRow {
  queryId: string;
  query: string;
  groundedness: number;
  completeness: number;
  correctness: number;
  hallucination: boolean;
  answerableFromContext: boolean;
  judgeMean: number;
  failureType: string | null;
  recallAt10: number;
  totalMs: number;
}

export interface RetrievalAggregate {
  recallAt5: number;
  recallAt10: number;
  mrr: number;
  ndcg: number;
  hitAt1: number;
  hitAt5: number;
  hitAt10: number;
}

export interface SystemAggregate {
  systemLabel: string;
  total: number;
  judge: {
    groundedness: number | null;
    completeness: number | null;
    correctness: number | null;
    judgeMean: number | null;
  };
  hallucinationRate: number;
  failureTypeCounts: Record<string, number>;
  answerableRate: number;
}

export interface LatencyAggregate {
  retrievalMs: number;
  generationMs: number;
  totalMs: number;
  totalP95Ms: number;
}

/** Per-question side-by-side entry, aligned on queryId. */
export interface PairedRow {
  queryId: string;
  query: string;
  a: JudgedRow | null;
  b: JudgedRow | null;
}

/** Which page URLs a system actually ingested. Emitted by each driver. */
export interface CoverageManifest {
  systemLabel: string;
  ingestedUrls: string[];
  counts: { ingested: number; files?: number };
}

/** Ingestion comparison rendered alongside the metrics. */
export interface CoverageReport {
  onlyInA: string[];
  onlyInB: string[];
  inBoth: number;
  /** Ground-truth URLs absent from that system's index. */
  missingGroundTruthA: string[];
  missingGroundTruthB: string[];
}

export interface ComparisonPayload {
  reportA: { systemLabel: string; questionSetVersion: string; sessionId: string };
  reportB: { systemLabel: string; questionSetVersion: string; sessionId: string };
  versionMismatch: boolean;
  /** queryIds present in one report but not the other. */
  coverageMismatch: { onlyInA: string[]; onlyInB: string[] };
  retrieval: { a: RetrievalAggregate; b: RetrievalAggregate };
  aggregates: { a: SystemAggregate; b: SystemAggregate };
  judgedRows: { a: JudgedRow[]; b: JudgedRow[] };
  pairedRows: PairedRow[];
  latency: { a: LatencyAggregate; b: LatencyAggregate };
  coverage: CoverageReport | null;
}
