import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EvalReport } from '$lib/types/compare';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$lib/server/db/client', () => ({ sql: vi.fn() }));

const judgeAnswer = vi.fn();
vi.mock('$lib/server/evaluation/judge', async () => {
  const actual = await vi.importActual<typeof import('$lib/server/evaluation/judge')>(
    '$lib/server/evaluation/judge'
  );
  return { ...actual, judgeAnswer };
});

const { judgeReport } = await import('./judge-report');
const { createMemoryStore } = await import('$lib/server/evaluation/judge-cache');

const row = (over = {}) => ({
  queryId: 'q1',
  query: 'Q?',
  answer: 'A',
  context: 'C',
  expectedUrls: ['https://x.tld/1'],
  retrievedUrls: ['https://x.tld/1'],
  retrieval: { recallAt5: 1, recallAt10: 1, mrr: 1, ndcg: 1, hitAt1: 1, hitAt5: 1, hitAt10: 1 },
  latency: { retrievalMs: 1, generationMs: 2, totalMs: 3 },
  ...over,
});

const report = (rows: unknown[]): EvalReport =>
  ({
    systemLabel: 's',
    sessionId: 'sess',
    questionSetVersion: 'v1',
    generatedAt: '2026-08-28T00:00:00Z',
    rows,
    summary: {},
  }) as EvalReport;

beforeEach(() => {
  judgeAnswer.mockReset();
  judgeAnswer.mockResolvedValue({
    groundedness: 4, completeness: 4, answerQuality: 4,
    hallucination: false, answerableFromContext: true,
  });
});

describe('judgeReport', () => {
  it('judges identical rows only once when a cache store is supplied', async () => {
    const store = createMemoryStore();
    await judgeReport(report([row(), row({ queryId: 'q1' })]), { store });
    expect(judgeAnswer).toHaveBeenCalledTimes(1);
  });

  it('reuses a verdict across two separate reports with the same content', async () => {
    const store = createMemoryStore();
    await judgeReport(report([row()]), { store });
    await judgeReport(report([row()]), { store });
    expect(judgeAnswer).toHaveBeenCalledTimes(1);
  });

  it('labels rows not_ingested and skips the judge for them', async () => {
    const coverage = { systemLabel: 's', ingestedUrls: ['https://x.tld/other'], counts: { ingested: 1 } };
    const judged = await judgeReport(report([row()]), { coverage });
    expect(judged[0].failureType).toBe('not_ingested');
    expect(judgeAnswer).not.toHaveBeenCalled();
  });

  it('judges normally when coverage contains the ground-truth page', async () => {
    const coverage = { systemLabel: 's', ingestedUrls: ['https://x.tld/1'], counts: { ingested: 1 } };
    const judged = await judgeReport(report([row()]), { coverage });
    expect(judged[0].failureType).toBe('normal');
    expect(judgeAnswer).toHaveBeenCalledTimes(1);
  });

  it('still works with no options at all', async () => {
    const judged = await judgeReport(report([row()]));
    expect(judged).toHaveLength(1);
    expect(judged[0].failureType).toBe('normal');
  });

  it('a different answer for the same queryId misses the cache', async () => {
    const store = createMemoryStore();
    await judgeReport(report([row(), row({ answer: 'DIFFERENT' })]), { store });
    expect(judgeAnswer).toHaveBeenCalledTimes(2);
  });
});
