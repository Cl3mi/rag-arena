import { describe, it, expect } from 'vitest';
import { aggregateJudged, pairRows, coverageMismatch } from './aggregate';
import type { JudgedRow } from '$lib/types/compare';

const jr = (over: Partial<JudgedRow>): JudgedRow => ({
  queryId: 'q',
  query: 'x',
  groundedness: 4,
  completeness: 4,
  correctness: 4,
  hallucination: false,
  answerableFromContext: true,
  judgeMean: 4,
  failureType: 'normal',
  recallAt10: 1,
  totalMs: 100,
  ...over,
});

describe('aggregateJudged', () => {
  it('excludes unanswerable rows (scores 0) from judge averages', () => {
    const rows = [
      jr({ groundedness: 4, completeness: 4, correctness: 4, judgeMean: 4 }),
      jr({
        answerableFromContext: false,
        groundedness: 0,
        completeness: 0,
        correctness: 0,
        judgeMean: 0,
        failureType: 'retrieval_failure',
      }),
    ];
    const agg = aggregateJudged('sys', rows);
    expect(agg.judge.groundedness).toBe(4);
    expect(agg.judge.judgeMean).toBe(4);
    expect(agg.answerableRate).toBe(0.5);
  });

  it('counts failure types and hallucination rate', () => {
    const rows = [
      jr({ failureType: 'normal' }),
      jr({ failureType: 'normal' }),
      jr({ failureType: 'hallucination_failure', hallucination: true }),
    ];
    const agg = aggregateJudged('sys', rows);
    expect(agg.failureTypeCounts).toEqual({ normal: 2, hallucination_failure: 1 });
    expect(agg.hallucinationRate).toBeCloseTo(1 / 3);
    expect(agg.total).toBe(3);
  });

  it('returns null judge means when every row is unanswerable', () => {
    const rows = [
      jr({
        answerableFromContext: false,
        groundedness: 0,
        completeness: 0,
        correctness: 0,
        judgeMean: 0,
      }),
    ];
    const agg = aggregateJudged('sys', rows);
    expect(agg.judge.groundedness).toBeNull();
  });

  it('buckets an unclassified row rather than dropping it', () => {
    const agg = aggregateJudged('sys', [jr({ failureType: null })]);
    expect(agg.failureTypeCounts).toEqual({ unclassified: 1 });
    expect(agg.total).toBe(1);
  });

  it('handles an empty report without dividing by zero', () => {
    const agg = aggregateJudged('sys', []);
    expect(agg.total).toBe(0);
    expect(agg.hallucinationRate).toBe(0);
    expect(agg.judge.judgeMean).toBeNull();
  });
});

describe('pairRows', () => {
  it('aligns rows by queryId and keeps unmatched ones with a null side', () => {
    const a = [jr({ queryId: 'q1', query: 'first' }), jr({ queryId: 'q2', query: 'second' })];
    const b = [jr({ queryId: 'q2', query: 'second' }), jr({ queryId: 'q3', query: 'third' })];
    const paired = pairRows(a, b);
    expect(paired.map((p) => p.queryId)).toEqual(['q1', 'q2', 'q3']);
    expect(paired[0].b).toBeNull();
    expect(paired[1].a).not.toBeNull();
    expect(paired[1].b).not.toBeNull();
    expect(paired[2].a).toBeNull();
  });
});

describe('coverageMismatch', () => {
  it('reports queries answered by only one system', () => {
    const a = [jr({ queryId: 'q1' }), jr({ queryId: 'q2' })];
    const b = [jr({ queryId: 'q2' })];
    expect(coverageMismatch(a, b)).toEqual({ onlyInA: ['q1'], onlyInB: [] });
  });

  it('is empty when both cover the same queries', () => {
    const a = [jr({ queryId: 'q1' })];
    const b = [jr({ queryId: 'q1' })];
    expect(coverageMismatch(a, b)).toEqual({ onlyInA: [], onlyInB: [] });
  });
});

describe('aggregateJudged excludes not_ingested from quality rates', () => {
  const ingestedRows = [
    jr({ hallucination: true, answerableFromContext: true }),
    jr({ hallucination: false, answerableFromContext: true }),
  ];
  const notIngested = jr({
    failureType: 'not_ingested',
    hallucination: false,
    answerableFromContext: false,
    groundedness: 0,
    completeness: 0,
    correctness: 0,
    judgeMean: 0,
  });

  it('does not let uncrawled pages flatter the hallucination rate', () => {
    const withGap = aggregateJudged('s', [...ingestedRows, notIngested, notIngested]);
    const withoutGap = aggregateJudged('s', ingestedRows);
    // 1 of the 2 genuinely judged rows hallucinated, regardless of crawl gaps.
    expect(withGap.hallucinationRate).toBe(0.5);
    expect(withGap.hallucinationRate).toBe(withoutGap.hallucinationRate);
  });

  it('does not let uncrawled pages depress the answerable rate', () => {
    const withGap = aggregateJudged('s', [...ingestedRows, notIngested, notIngested]);
    expect(withGap.answerableRate).toBe(1);
  });

  it('still reports every row in total and failureTypeCounts', () => {
    const r = aggregateJudged('s', [...ingestedRows, notIngested]);
    expect(r.total).toBe(3);
    expect(r.failureTypeCounts.not_ingested).toBe(1);
  });

  it('returns zero rates when every row was uncrawled', () => {
    const r = aggregateJudged('s', [notIngested, notIngested]);
    expect(r.hallucinationRate).toBe(0);
    expect(r.answerableRate).toBe(0);
  });
});
